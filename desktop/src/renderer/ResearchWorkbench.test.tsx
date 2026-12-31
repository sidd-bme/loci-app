// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ViewerRequestQueue } from "../main/viewer-request-queue";
import { SPOTIFLOW_3D } from "../shared/spotiflow3d";
import { specialist } from "../shared/specialists";
import { spotiflowIdentity } from "../shared/spotiflow";
import { RECIPE_BUDGETS } from "../shared/recipe-resources";
import ResearchWorkbench from "./ResearchWorkbench";
import agentFixture from "./__fixtures__/agent-sessions-snapshot.json";
import { dispatchWorkbenchCommand } from "./workbench-commands";
import { FIRST_STUDY_SOURCE_SHA256 } from "./first-study-display";
import { DEFAULT_ANNOTATION_DRAFT_FIELDS, type AnnotationDraftList } from "../shared/annotation-drafts";
import type { DisplayInspectorBinding, DisplayInspectorOwnerApi } from "../shared/display-inspector-api";
import type { PreprocessInspectorEdit } from "../shared/preprocess-inspector-api";
import { inspectorPair } from "./score-inspector.test-utils";
import { dropPanelOutside, installPanelPointerCapture, panelDropPoint, panelPointer } from "./panel-pointer.test-utils";
import type {
  ResearchBatchReceipt,
  ResearchBatchTask,
  ResearchDesktopApi,
  ResearchJob,
  ResearchResult,
  ResearchLabelsImportPreview,
  ResearchSelection,
  ResearchSnapshot,
} from "../shared/research-contracts";

import type { IntensityReport, SampleSheetPreview } from "../shared/intensity-contracts";
import type { OrganoidGraph } from "../shared/organoidtracker";
import type { ScientificExportRequest, ScientificExportPreview } from "../shared/scientific-export-contracts";

let canvasContext: Record<string, ReturnType<typeof vi.fn>>;
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  canvasContext = Object.fromEntries(
    [
      "setTransform", "fillRect", "drawImage", "beginPath", "moveTo",
      "lineTo", "closePath", "arc", "stroke", "fillText", "setLineDash", "save", "restore", "ellipse", "fill",
    ].map((name) => [name, vi.fn()]),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    canvasContext as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.matches(".image-viewport > canvas")) {
        return {
          left: 0,
          top: 0,
          right: 640,
          bottom: 480,
          width: 640,
          height: 480,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    },
  );
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 64;
      naturalHeight = 48;
      private value = "";
      set src(value: string) {
        this.value = value;
        const match = value.match(/#viewer-(\d+)x(\d+)$/);
        if (match) {
          this.naturalWidth = Number(match[1]);
          this.naturalHeight = Number(match[2]);
        }
        queueMicrotask(() => this.onload?.());
      }
      get src() {
        return this.value;
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const snapshot: ResearchSnapshot = {
  project: { title: "Test study" },
  sources: [
    {
      id: "a".repeat(32),
      name: "Specimen",
      sha256: "b".repeat(64),
      metadata: {
        format: "OME-TIFF",
        dimensions: { x: 64, y: 48, z: 3, t: 1, c: 2 },
        levels: [{ index: 0, dimensions: { x: 64, y: 48, z: 3, t: 1, c: 2 } }],
        channel_names: ["DAPI", "Marker"],
      },
    },
  ],
  results: [
    {
      id: "c".repeat(32),
      source_id: "a".repeat(32),
      kind: "segmentation",
      created_at: "now",
      revision_hash: "d".repeat(64),
      object_count: 1,
    },
  ],
  samples: [],
  recipes: [],
  displays: [],
  selections: [],
  jobs: [],
  operations: {
    view: { mutates: false, summary: "view" },
    volume_view: { mutates: false, summary: "volume" },
    preview_recipe: { mutates: false, summary: "preview" },
    run_recipe: { mutates: true, summary: "run" },
    result: { mutates: false, summary: "result" },
    sample: { mutates: true, summary: "sample" },
  },
};
const geometry = {
  axes: "ZYX",
  affine: [
    [1, 0, 0, 0],
    [0, 2, 0, 0],
    [0, 0, 3, 0],
    [0, 0, 0, 1],
  ],
  unit: "um",
  frame: "image",
};
function resultView(
  result = snapshot.results[0],
  axis: "x" | "y" | "z" = "z",
  index = 1,
  shape: number[] = [3, 48, 64],
) {
  return {
    image: "data:image/png;base64,result",
    shape,
    result_id: result.id,
    revision_hash: result.revision_hash,
    axis,
    index,
    geometry,
  };
}
function resultPage(
  request: Record<string, unknown>,
  results: ResearchSnapshot["results"],
  measurements: Array<Record<string, unknown>> = [],
) {
  const result = results.find((item) => item.id === request.result_id);
  if (!result) throw new Error("Result page mock requires an exact fixture identity");
  return { result, measurements };
}
function correctionInfo(result = snapshot.results[0]) {
  return {
    result_id: result.id,
    revision_hash: result.revision_hash,
    label_sha256: "1".repeat(64),
    shape: [3, 48, 64],
    label_ids: [1, 2],
    parent_id: null,
    measurement_channels: [{ index: 0, name: "Raw 1", basis: "raw-source-channel-values" }],
    derived_measurement_arrays: null,
  };
}
function labelsPreview(request: Parameters<NonNullable<ResearchDesktopApi["labelsImportPreview"]>>[0]): ResearchLabelsImportPreview {
  return { ...request, grant_id: "e".repeat(32), geometry: null,
    file_name: "known-labels.tif", file_sha256: "1".repeat(64), file_size_bytes: 1024,
    original_dtype: "uint32", shape: [request.selection.height, request.selection.width], axes: "YX", object_count: 2,
    labels_sha256: "2".repeat(64), format: "TIFF", profile: "scalar-native-yx/v1", estimated_working_bytes: 4096,
    measurement_channel: { index: request.selection.c, name: "Raw channel 1", basis: "raw-source-channel-values" }, calibration_handling: {},
    image: "data:image/png;base64,cG5n", preview_width: 64, preview_height: 48 };
}
function viewerContractResponse(
  operation: string,
  request: Record<string, unknown>,
  active: ResearchSnapshot,
) {
  const source = active.sources.find((item) => item.id === request.source_id);
  if (!source) return undefined;
  if (operation === "viewer_defaults") {
    const count = source.metadata.sample_semantics === "RGB"
      ? 1
      : (source.metadata.dimensions?.c ?? 1);
    return {
      source_id: source.id,
      source_sha256: source.sha256,
      basis: "Source acquisition range",
      channels: Array.from({ length: count }, (_, channel) => ({
        channel,
        low: 0,
        high: 255,
        gamma: 1,
        color: "#ffffff",
        opacity: 1,
        visible: true,
      })),
    };
  }
  if (operation === "source_view") {
    return {
      source_id: source.id,
      source_sha256: source.sha256,
      revision: 0,
      state: null,
    };
  }
  if (operation === "save_source_view") {
    return {
      source_id: source.id,
      source_sha256: source.sha256,
      revision: Number(request.expected_revision) + 1,
      state: request.state,
    };
  }
  if (operation === "source_annotations") {
    return {
      source_id: source.id,
      source_sha256: source.sha256,
      revision: 0,
      annotations: [],
      can_undo: false,
      can_redo: false,
    };
  }
  if (operation === "viewer_tile") {
    const dimensions = source.metadata.dimensions!;
    const selection = request.selection as
      | { width?: number; height?: number }
      | undefined;
    const width = request.overview ? Math.min(1024, dimensions.x) : Number(selection?.width);
    const height = request.overview ? Math.min(1024, dimensions.y) : Number(selection?.height);
    return {
      image: `data:image/png;base64,viewer#viewer-${width}x${height}`,
      source_sha256: source.sha256,
      ...(request.overview ? {
        source_extent: [dimensions.x, dimensions.y],
        selection: { t: request.t ?? 0, z: request.z ?? 0, c: request.c ?? 0, z_stop: request.z_stop ?? null },
        projection: request.projection ?? null,
        width,
        height,
      } : { selection: request.selection }),
    };
  }
  return undefined;
}
function api(overrides: Partial<ResearchDesktopApi> = {}): ResearchDesktopApi {
  let activeSnapshot = snapshot;
  const batchJobs: ResearchJob[] = [];
  const suppliedSnapshot = overrides.getSnapshot;
  const suppliedExecute = overrides.execute;
  const getSnapshot = vi.fn(async () => {
    const value = suppliedSnapshot ? await suppliedSnapshot() : snapshot;
    if (!value) return value;
    const batchIds = new Set(batchJobs.map((job) => job.id));
    activeSnapshot = {
      ...value,
      jobs: [...value.jobs.filter((job) => !batchIds.has(job.id)), ...batchJobs],
    };
    return activeSnapshot;
  });
  const execute = vi.fn(
    async (operation: string, request: Record<string, unknown>) => {
      const viewerResponse = viewerContractResponse(
        operation,
        request,
        activeSnapshot,
      );
      if (viewerResponse !== undefined) {
        if (operation === "viewer_tile" && !request.overview && suppliedExecute) {
          const legacy = (await suppliedExecute("view", {
            source_id: request.source_id,
            selection: request.selection,
            channels: request.channels,
            ...(request.projection ? { projection: request.projection } : {}),
          })) as { image?: string };
          const response = viewerResponse as { image: string };
          if (legacy?.image) {
            response.image = `${legacy.image}${response.image.slice(response.image.indexOf("#viewer-"))}`;
          }
        }
        return viewerResponse;
      }
      if (suppliedExecute) return suppliedExecute(operation, request);
      if (operation === "view") {
        return { image: "data:image/png;base64,one" };
      }
      if (operation === "result") {
        return resultPage(request, activeSnapshot.results, [{ label: 1, area: 22 }]);
      }
      if (operation === "result_view") return resultView();
      return {};
    },
  );
  const submitBatch = vi.fn(async (tasks: ResearchBatchTask[]): Promise<ResearchBatchReceipt> => {
    const batchId = "8".repeat(32);
    for (const [index, task] of tasks.entries()) {
      batchJobs.push({
        id: (index + 1).toString(16).padStart(32, "0"),
        operation: task.operation,
        request: task.operation === "run_recipe"
          ? task.request
          : { source_id: task.source.id, task_request: task.request },
        request_key: `loci-batch:${batchId}:initial:${String(index).padStart(5, "0")}`,
        request_hash: (index + 17).toString(16).padStart(64, "0"),
        state: "queued",
        created_at: `2026-09-08T00:00:${String(index).padStart(2, "0")}Z`,
        updated_at: `2026-09-08T00:00:${String(index).padStart(2, "0")}Z`,
        progress: 0,
        cancel_requested: false,
        result_ids: [],
        error: null,
      });
    }
    return { batch_id: batchId, jobs: structuredClone(batchJobs) };
  });
  const runBatchJob = vi.fn(async (_batchId: string, jobId: string) => {
    const job = batchJobs.find((candidate) => candidate.id === jobId);
    if (!job) throw new Error("Unknown batch job");
    job.state = "running";
    const request = job.operation === "run_recipe"
      ? job.request
      : job.request.task_request as Record<string, unknown>;
    try {
      const output = await execute(job.operation, request);
      const resultId = (output as { result?: { id?: string } })?.result?.id;
      job.state = "succeeded";
      job.progress = 1;
      job.result_ids = resultId ? [resultId] : [];
      return output;
    } catch (error) {
      job.state = "failed";
      job.error = error instanceof Error ? error.message : "Batch failed.";
      throw error;
    }
  });
  return {
    createStudy: vi.fn().mockResolvedValue(snapshot),
    openStudy: vi.fn().mockResolvedValue(snapshot),
    addSources: vi.fn().mockResolvedValue(snapshot),
    reviewResult: vi.fn().mockResolvedValue({}),
    exportResult: vi.fn().mockResolvedValue({}),
    exportBatch: vi.fn().mockResolvedValue({
      exportedCount: 1, selectedCount: 1, mode: "bundles+summary",
      manifestName: "loci_batch_manifest.json", summaryName: "loci_count_summary.csv",
    }),
    cancelJob: vi.fn().mockResolvedValue({}),
    submitBatch,
    runBatchJob,
    resumeBatch: vi.fn(async (batchId) => ({ batch_id: batchId, jobs: structuredClone(batchJobs) })),
    retryBatch: vi.fn(async (batchId) => ({ batch_id: batchId, jobs: structuredClone(batchJobs) })),
    ...overrides,
    getSnapshot,
    execute,
  };
}

async function selectHistoryResult(name = /^Segmentation,/i) {
  const sourcesHeading = await screen.findByRole("heading", { name: /^Images(?: \(\d+\))?$/, level: 2 });
  const button = await within(sourcesHeading.closest("aside")!).findByRole("button", { name });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  return button;
}

const workbenchToolLabels = {
  Display: "Image & channels", Annotate: "Draw & measure", Epidermis: "Epidermal thickness", Correction: "Edit labels & ROIs",
  Analyze: "Segment & measure", Process: "Preprocess", Model: "Use a model", Quantify: "Fluorescence & field assay",
  Temporal: "Track over time", Registration: "Register & resample", Info: "Details & export", Population: "Statistics & objects", Study: "Study & batch",
};

function chooseTool(navigation: HTMLElement, group: "View" | "Annotate" | "Analyze" | "Results", tool: keyof typeof workbenchToolLabels) {
  const tools = within(navigation.parentElement!);
  fireEvent.click(within(navigation).getByRole("button", { name: group }));
  const toolName = `${group} tool`;
  fireEvent.click(tools.getByLabelText(toolName, { selector: "button" }));
  const options = within(tools.getByLabelText(toolName, { selector: '[role="listbox"]' }));
  fireEvent.click(options.getByRole("option", { name: workbenchToolLabels[tool] }));
}

async function openTool(
  group: "View" | "Annotate" | "Analyze" | "Results",
  tool: keyof typeof workbenchToolLabels,
  studySection: "samples" | "summary" | "intensity" | "batch" = "batch",
  toolScope?: HTMLElement,
) {
  // Hidden study/analysis panels stay mounted. Search only the visible tool
  // header, rather than recomputing names/visibility for every workspace button.
  const navigation = await (toolScope ? within(toolScope) : screen).findByRole("navigation", { name: "Task groups" });
  chooseTool(navigation, group, tool);
  if (tool === "Study") {
    const study = await screen.findByRole("region", { name: "Study workspace" });
    const sections = within(await within(study).findByRole("tablist", { name: "Study sections" }));
    fireEvent.click(await sections.findByRole("tab", { name: { samples: "Samples", summary: "Summary", intensity: "Intensity", batch: "Batch" }[studySection] }));
    for (const details of study.querySelectorAll<HTMLDetailsElement>("details.study-analysis-section")) {
      details.open = true; fireEvent(details, new Event("toggle"));
    }
  }
}
async function openAdvancedTool(tool: string) {
  const navigation = await screen.findByRole("navigation", { name: "Task groups" });
  const tools = within(navigation.parentElement!);
  fireEvent.click(await tools.findByRole("button", { name: "Search all tools" }));
  fireEvent.change(await tools.findByLabelText("Search all tools"), {
    target: { value: tool },
  });
  const options = within(await tools.findByRole("listbox", { name: "All tools" }));
  fireEvent.click(await options.findByRole("option", { name: new RegExp(tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }));
}
describe("ResearchWorkbench", () => {
  async function openAtlasProfile(container: HTMLElement, profile: string, action: string) {
    const file = container.querySelector<HTMLDetailsElement>("details.workbench-file-menu")!;
    if (!file.open) fireEvent.click(file.querySelector("summary")!);
    fireEvent.click(within(file).getByRole("button", { name: "Model Zoo…" }));
    const zoo = await screen.findByRole("dialog", { name: "Model Zoo" });
    fireEvent.click(zoo.querySelector(`article[data-model-id="${profile}"] .model-zoo-card__select`)!);
    return within(zoo).getByRole("button", { name: action });
  }

  it("treats an instrument-only study as a first-class workspace and routes drops without creating images", async () => {
    const project = { title: "UV", project_id: "7".repeat(32), counts: { instrument_runs: 1 } };
    const empty = { ...snapshot, project, sources: [], results: [] };
    const openData = vi.fn().mockResolvedValue(undefined), dropData = vi.fn().mockResolvedValue(undefined);
    const openDropped = vi.fn().mockResolvedValue(null);
    let changed!: (id: string) => void;
    const getSnapshot = vi.fn().mockResolvedValue(null);
    const key = { sha256: "b".repeat(64), revision: 3 };
    const instrumentRuns = vi.fn().mockResolvedValue([{ ...key, count: 6, members: { spectra: {} },
      file_labels: { spectra: "Scan.tsv" }, linked: true, view: { reading: 0, compare: 2 } }]);
    render(<ResearchWorkbench api={api({ getSnapshot, openData, dropData, openDropped, instrumentRuns,
      onInstrumentStudyChanged: listener => { changed = listener; return () => {}; } })} onBack={vi.fn()} />);
    const main = await screen.findByRole("main", { name: "Loci workspace" });
    fireEvent.click(screen.getByRole("button", { name: "Open instrument data" }));
    expect(openData).toHaveBeenCalledWith();
    const files = [new File(["report"], "sample.csv"), new File(["export"], "scan.TSV")];
    fireEvent.drop(main, { dataTransfer: { types: ["Files"], files } });
    expect(dropData).toHaveBeenCalledWith(files);
    expect(openDropped).not.toHaveBeenCalled();
    getSnapshot.mockResolvedValue(empty);
    act(() => changed(project.project_id));
    expect(await screen.findByText("Scan.tsv")).toBeVisible();
    expect(screen.getByText("Readings 1 and 3")).toBeVisible();
    expect(screen.getByLabelText("Show image list")).toBeVisible();
    expect(screen.getByLabelText("Show tools panel")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Open Data Analysis" }));
    expect(openData).toHaveBeenLastCalledWith(key);
    fireEvent.click(screen.getByLabelText("Show tools panel"));
    expect(screen.getByLabelText("Hide tools panel")).toBeVisible();
  });

  it("keeps Data Analysis one click away in a mixed study", async () => {
    const openData = vi.fn().mockResolvedValue(undefined);
    const mixed = { ...snapshot, project: { ...snapshot.project, counts: { instrument_runs: 2 } } };
    render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(mixed), openData })} onBack={vi.fn()} />);
    const action = await screen.findByRole("button", { name: "Open Data Analysis" });
    expect(action).toHaveAttribute("data-loci-help", "Data Analysis, 2 saved runs");
    fireEvent.click(action);
    expect(openData).toHaveBeenCalledExactlyOnceWith();
  });

  it("discovers a first CLI-created grant from an idle image-free study when opening the Agent drawer", async () => {
    const project = { title: "Readings", project_id: "4".repeat(32), counts: { instrument_runs: 1 } };
    const empty = { ...snapshot, project, sources: [], results: [] };
    const sessions = structuredClone(agentFixture) as NonNullable<ResearchSnapshot["agent_sessions"]>;
    sessions.policies = [{ ...sessions.policies[0], schema: "loci.agent-policy/v12", source_ids: [],
      project_id: project.project_id, bundle_name: "Local access", permission_mode: "inspect_only",
      instrument_view: { sha256: "a".repeat(64), view_sha256: "b".repeat(64), revision: 1 },
      instrument_selection: { plate_size: 96, reading: 15, compare: null },
      actions: ["instrument_comparison_get"], disclosures: ["measurements"] }];
    sessions.sessions = []; sessions.connected_count = 0; sessions.approvals = []; sessions.pending_approval_count = 0;
    const read = vi.fn().mockResolvedValue(empty), controlAgentSession = vi.fn();
    render(<ResearchWorkbench api={api({ getSnapshot: read, controlAgentSession })} onBack={vi.fn()} />);
    const trigger = await screen.findByRole("button", { name: "Agent session status" });
    read.mockResolvedValue({ ...empty, agent_sessions: sessions });
    fireEvent.click(trigger);
    const permissions = await screen.findByText("Connection and permissions");
    if (!(permissions.parentElement as HTMLDetailsElement).open) fireEvent.click(permissions);
    const grant = await screen.findByLabelText("Agent policy Local access");
    expect(within(grant).getByText("B4")).toBeVisible();
    fireEvent.click(within(grant).getByRole("button", { name: "Revoke access" }));
    await waitFor(() => expect(controlAgentSession).toHaveBeenCalledWith(expect.objectContaining({
      action: "revoke_policy", policy_sha256: sessions.policies[0].policy_sha256,
    })));
  });

  it("opens Cytometry beside Molecular data from the workspace File menu", async () => {
    const openCytometry = vi.fn().mockResolvedValue(undefined);
    const bridge = api({ openMolecular: vi.fn(), openCytometry });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const file = await screen.findByText("File");
    fireEvent.click(file);
    const menu = within(file.parentElement!);
    const fcs = menu.getByRole("button", { name: "Open FCS…" });
    expect(menu.getByText("Open molecular data…").nextElementSibling).toBe(fcs);
    fireEvent.click(fcs);
    expect(openCytometry).toHaveBeenCalledExactlyOnceWith();
  });

  it("shows saved fields in an image-free study and ignores updates from a different study", async () => {
    const project = { title: "Fields", project_id: "1".repeat(32) };
    const empty = { ...snapshot, project, sources: [], results: [] };
    const openMolecular = vi.fn().mockResolvedValue(undefined);
    let update!: (id: string) => void;
    const read = vi.fn(async (): Promise<ResearchSnapshot> => empty);
    const bridge = api({ getSnapshot: read, openMolecular,
      onMolecularStudyChanged: listener => { update = listener; return () => {}; } });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByText("Open an image to begin");
    const canvas = within(container.querySelector<HTMLElement>(".research-empty-canvas-content")!);
    expect(canvas.getByText("Open molecular data…")).toBeVisible();
    read.mockClear();
    read.mockResolvedValue({ ...empty, project: { ...project, counts: { boundary_comparisons: 1 } } });
    act(() => update("other"));
    expect(read).not.toHaveBeenCalled();
    expect(canvas.queryByText("Review saved fields")).toBeNull();
    act(() => update(project.project_id));
    fireEvent.click(await canvas.findByRole("button", { name: "Review saved fields" }));
    expect(openMolecular).toHaveBeenCalledOnce();
    expect(canvas.getByText("One saved molecular field")).toBeVisible();
    expect(canvas.queryByText("Open an image to begin")).toBeNull();
  });

  it("locates a Spotiflow subpixel centre on its exact native channel and clears points on a plane change", async () => {
    const study = structuredClone(snapshot), src = study.sources[0];
    src.source_kind = "native"; src.metadata.selected_series = 0; src.metadata.sample_semantics = "none";
    const table = { id: "1".repeat(32), source_id: src.id, source_sha256: src.sha256, width: 64, height: 48,
      series: 0, t: 0, c: 0, z: 1, point_count: 1, file_sha256: "2".repeat(64), document_sha256: "1".repeat(64),
      model: "fluo_live", software_version: "0.6.5" };
    const row = { point_id: 1, x: 8.25, y: 11.75, x_text: "8.25", y_text: "11.75", pixel_x: 8, pixel_y: 12,
      raw_value: 0, detector_probability: 0.9, upstream_intensity: 15.1 };
    const listSpotiflow = vi.fn<NonNullable<ResearchDesktopApi["listSpotiflow"]>>(async b => ({ tables: b.c === 0 ? [table] : [] }));
    let deliverPage!: () => void;
    const pageReady = new Promise<void>(resolve => { deliverPage = resolve; });
    const spotiflowPoints = vi.fn<NonNullable<ResearchDesktopApi["spotiflowPoints"]>>(async () => {
      await pageReady;
      return { table, rows: [row], total: 1, offset: 0 };
    });
    const bridge = api({ getSnapshot: async () => study, listSpotiflow, spotiflowPoints, importSpotiflow: async () => null });
    const original = bridge.execute;
    let release!: () => void;
    const secondChannel = new Promise<void>(resolve => { release = resolve; });
    bridge.execute = async (operation, request, options) => {
      if (operation === "viewer_tile" && request.overview && request.c === 1) await secondChannel;
      return original(operation, request, options);
    };
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible");
    const action = await openAtlasProfile(container, "spotiflow-fluo-live", "Detect spots");
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(action);
    await waitFor(() => expect(spotiflowPoints).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: src.id, source_sha256: src.sha256, series: 0, t: 0, z: 1, c: 0 }), table.id, 0, expect.any(Number),
    ));
    const panel = within(screen.getByLabelText("Detected points", { selector: "section" }));
    expect(panel.queryByRole("table", { name: "Detected point coordinates" })).toBeNull();
    await act(async () => { deliverPage(); });
    const coordinates = await panel.findByRole("table", { name: "Detected point coordinates" });
    const point = within(coordinates).getByRole("button", { name: "Select point 1" });
    await waitFor(() => expect(point).toBeEnabled());
    fireEvent.click(point);
    fireEvent.click(within(panel.getByRole("region", { name: "Point 1 measurements" })).getByRole("button", { name: "Locate point" }));
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => {
      expect(JSON.parse(viewer.dataset.camera!)).toMatchObject({ x: 8.75, y: 12.25 });
      expect(viewer.querySelector("canvas")).toHaveAttribute("data-detected-selected", "1");
    });
    expect(canvasContext.arc).toHaveBeenCalledWith(320, 240, 7, 0, 2 * Math.PI);
    fireEvent.change(screen.getByLabelText("Detection C"), { target: { value: "2" } });
    await waitFor(() => expect(listSpotiflow).toHaveBeenLastCalledWith(expect.objectContaining({ c: 1, z: 1 })));
    await waitFor(() => expect(viewer.querySelector("canvas")).not.toHaveAttribute("data-detected-table"));
    const nextPanel = within(screen.getByLabelText("Detected points", { selector: "section" }));
    expect(nextPanel.queryByRole("button", { name: "Locate point" })).toBeNull();
    const choose = nextPanel.getByRole("button", { name: "Import Spotiflow CSV…" });
    expect(choose).toHaveAccessibleDescription(/native pixel coordinates refer to the full source plane/);
    expect(choose).toBeDisabled();
    await act(async () => { release(); });
    await waitFor(() => expect(choose).toBeEnabled());
  });

  it("routes the selected Spotiflow 3D checkpoint into stack spots with the native sampling", async () => {
    const study = structuredClone(snapshot), source = study.sources[0];
    source.source_kind = "native";
    Object.assign(source.metadata, { axes: "TCZYX", selected_series: 0, sample_semantics: "none",
      channel_dtypes: ["uint16", "uint16"] });
    source.metadata.levels![0].calibration = { axes: "ZYX", spacing: [.24, .08, .08], unit: "µm" };
    const modelId = "spotiflow-smfish-3d", model = SPOTIFLOW_3D[modelId];
    const spotiflow3DStatus = vi.fn(async () => ({ model_id: modelId as typeof modelId,
      sha256: model.sha256, size_bytes: model.sizeBytes, platform_supported: true,
      runtime_ready: true, model_ready: true, ready: true }));
    const bridge = api({ getSnapshot: async () => study, spotiflow3DStatus });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible");
    await openAtlasProfile(container, "spotiflow-fluo-live", "Detect spots");
    const zoo = within(screen.getByRole("dialog", { name: "Model Zoo" }));
    fireEvent.change(zoo.getByLabelText("Spotiflow checkpoint"), { target: { value: modelId } });
    const open = zoo.getByRole("button", { name: "Detect in Z stack" });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    const panel = within(await screen.findByRole("region", { name: "Stack spots" }));
    expect(panel.getByLabelText("Detector")).toHaveValue(modelId);
    await waitFor(() => expect(panel.getByRole("button", { name: "Run and save spots" })).toBeEnabled());
    expect(panel.getByText(/Stack 0.24 × 0.08 × 0.08/)).toHaveTextContent("Reference 0.48 × 0.13 × 0.13");
    expect(spotiflow3DStatus).toHaveBeenCalledWith(modelId);
    fireEvent.change(panel.getByLabelText("Detector"), { target: { value: "log" } });
    expect(panel.getByLabelText("Spot sigma (µm)")).toBeVisible();
  });

  it("opens the gallery's Spotiflow checkpoint, binds the native preview and clears it on switch", async () => {
    const study = structuredClone(snapshot), source = study.sources[0];
    source.source_kind = "native";
    source.metadata.dimensions!.y = 64;
    source.metadata.levels![0].dimensions.y = 64;
    Object.assign(source.metadata, { selected_series: 0, sample_semantics: "none", channel_dtypes: ["uint16", "uint16"] });
    const modelId = "spotiflow-hybiss";
    const missing = { platform_supported: true, runtime_ready: true, model_ready: false, ready: false };
    const spotiflowStatus = vi.fn<NonNullable<ResearchDesktopApi["spotiflowStatus"]>>(async id =>
      id ? { ...missing, ...spotiflowIdentity(id) } : missing);
    const setupSpotiflow = vi.fn<NonNullable<ResearchDesktopApi["setupSpotiflow"]>>(async () =>
      ({ ...missing, ...spotiflowIdentity(modelId), model_ready: true, ready: true }));
    const previewSpotiflow = vi.fn<NonNullable<ResearchDesktopApi["previewSpotiflow"]>>(async binding => ({
      preview_id: "a".repeat(32), preview_sha256: "b".repeat(64), binding, point_count: 1,
      rows: [{ point_id: 1, y: 11.75, x: 8.25, intensity: 0, probability: 0.91 }], native_receipt: { model_id: modelId },
    }));
    const bridge = api({ getSnapshot: async () => study, listSpotiflow: async () => ({ tables: [] }),
      spotiflowStatus, setupSpotiflow, previewSpotiflow, saveSpotiflow: vi.fn() });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible");
    await openAtlasProfile(container, "spotiflow-fluo-live", "Detect spots");
    const zoo = within(screen.getByRole("dialog", { name: "Model Zoo" }));
    fireEvent.change(zoo.getByLabelText("Spotiflow checkpoint"), { target: { value: modelId } });
    const open = zoo.getByRole("button", { name: "Detect spots" });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    const panel = within(await screen.findByRole("region", { name: "Spotiflow detection" }));
    expect(panel.getByLabelText("Spotiflow checkpoint")).toHaveValue(modelId);
    const choose = await panel.findByRole("button", { name: "Choose model archive…" });
    await waitFor(() => expect(choose).toBeEnabled());
    expect(spotiflowStatus).toHaveBeenLastCalledWith(modelId);
    expect(setupSpotiflow).not.toHaveBeenCalled();
    fireEvent.click(choose);
    await waitFor(() => expect(setupSpotiflow).toHaveBeenCalledExactlyOnceWith("weights", modelId));
    const detect = await panel.findByRole("button", { name: "Preview detections" });
    expect(previewSpotiflow).not.toHaveBeenCalled();
    await waitFor(() => expect(detect).toBeEnabled());
    fireEvent.click(detect);
    await panel.findByRole("button", { name: "Save detections to study" });
    expect(previewSpotiflow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      source_id: source.id, source_sha256: source.sha256, width: 64, height: 64,
    }), modelId);
    const viewer = screen.getByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(viewer.querySelector("canvas")).toHaveAttribute("data-detected-preview", "b".repeat(64)));
    fireEvent.change(panel.getByLabelText("Spotiflow checkpoint"), { target: { value: "spotiflow-fluo-live" } });
    await waitFor(() => expect(viewer.querySelector("canvas")).not.toHaveAttribute("data-detected-preview"));
    expect(spotiflowStatus).toHaveBeenLastCalledWith();
    expect(bridge.saveSpotiflow).not.toHaveBeenCalled();
  });

  it("opens StarDist on the source plane and waits for the selected nuclear channel to paint", async () => {
    const study = structuredClone(snapshot), source = study.sources[0], previous = study.results[0];
    source.source_kind = "native";
    Object.assign(source.metadata, { selected_series: 0, sample_semantics: "none", channel_dtypes: ["uint16", "uint16"] });
    const planeGeometry = { axes: "YX", unit: "pixel", frame: "image",
      affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
    Object.assign(previous, { source_sha256: source.sha256, geometry: planeGeometry,
      selection: { level: 0, t: 0, z: 0, c: 0, x: 0, y: 0, width: 64, height: 48 },
      arrays: { image: { shape: [48, 64], dtype: "uint16" } } });
    const bridge = api({ getSnapshot: async () => study,
      stardist2dStatus: async () => ({ platform_supported: true, ready: true, runtime_shared: false, runtime_ready: true, model_ready: true }),
      setupStarDist2D: async () => null,
      execute: async (op, request) => {
        if (op === "result") return resultPage(request, study.results);
        if (op === "result_view") return { ...resultView(previous, "z", 0, [48, 64]), image: "data:image/png;base64,result#viewer-64x48", geometry: planeGeometry };
        return {};
      },
    });
    const normal = bridge.execute;
    let changing = false, pendingChannelRead = false, finish!: () => void;
    const paint = new Promise<void>(r => { finish = r; });
    bridge.execute = vi.fn(async (op, request, options) => {
      if (changing && op === "viewer_tile" && request.overview && request.c === 1) {
        pendingChannelRead = true;
        await paint;
      }
      return normal(op, request, options);
    });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay"));
    const action = await openAtlasProfile(container, "stardist-2d-versatile-fluo", "Run on this plane");
    fireEvent.click(action);
    const panel = within(await screen.findByRole("region", { name: "StarDist 2D nuclei" }));
    await waitFor(() => expect(panel.getByLabelText("Nuclear channel")).toBeEnabled());
    expect(viewer).not.toHaveAttribute("data-result-overlay");
    changing = true;
    fireEvent.change(panel.getByLabelText("Nuclear channel"), { target: { value: "1" } });
    await waitFor(() => expect(pendingChannelRead).toBe(true));
    expect(screen.getByRole("button", { name: "Run and save nuclear labels" })).toBeDisabled();
    await act(async () => { finish(); });
    const current = within(await screen.findByRole("region", { name: "StarDist 2D nuclei" }));
    await waitFor(() => expect(current.getByRole("button", { name: "Run and save nuclear labels" })).toBeEnabled());
    expect(current.getByLabelText("Nuclear channel")).toHaveValue("1");
    expect(viewer).not.toHaveAttribute("data-result-overlay");
  });

  it("discovers and cancels a new Tapenade job while the native run is pending", async () => {
    const study = structuredClone(snapshot), source = study.sources[0];
    study.project.project_id = "3".repeat(32);
    study.results = [];
    source.source_kind = "native";
    const dimensions = { x: 64, y: 48, z: 16, t: 1, c: 2 };
    Object.assign(source.metadata, {
      dimensions, levels: [{ index: 0, dimensions }], selected_series: 0,
      sample_semantics: "none", axes: "CZYX", channel_dtypes: ["uint16", "uint16"],
      physical_calibration: { axes: "ZYX", unit: "µm", spacing: [0.7, 0.7, 0.7] },
    });
    const job: ResearchJob = {
      id: "4".repeat(32), operation: "tapenade_segment", request: {},
      request_key: "tapenade-run", request_hash: "5".repeat(64), state: "running",
      created_at: "2026-12-06T00:00:00Z", updated_at: "2026-12-06T00:00:00Z",
      progress: 0, cancel_requested: false, result_ids: [], error: null,
    };
    let rejectRun!: (error: Error) => void;
    const cancelled: ResearchJob = { ...job, state: "cancelled", cancel_requested: true };
    const cancelJob = vi.fn(async () => {
      study.jobs = [cancelled];
      rejectRun(new Error("Analysis cancelled."));
      return cancelled;
    });
    const bridge = api({
      getSnapshot: async () => structuredClone(study),
      tapenadeStatus: async () => ({ platform_supported: true, runtime_ready: true, model_ready: true, ready: true }),
      setupTapenade: async () => null,
      cancelJob,
    });
    const original = bridge.execute;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation !== "tapenade_segment") return original(operation, request, options);
      study.jobs = [{ ...job, request }];
      return new Promise((_, reject) => { rejectRun = reject; });
    });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible");
    const action = await openAtlasProfile(container, "stardist-tapenade-3d", "Run on this volume");
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(action);
    const panel = within(await screen.findByRole("region", { name: "StarDist 3D nuclei" }));
    await panel.findByText("CPU environment registered and checkpoint verified.");
    await waitFor(() => expect(panel.getByRole("button", { name: "Run and save nuclear labels" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    const jobs = within(screen.getByRole("region", { name: "Job center" }));
    expect(jobs.getByText("Completed and running jobs appear here.")).toBeVisible();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(panel.getByRole("button", { name: "Run and save nuclear labels" }));
    expect(bridge.execute).toHaveBeenCalledWith("tapenade_segment", {
      source_id: source.id, source_sha256: source.sha256, series: 0,
      selection: { x: 0, y: 0, width: 64, height: 48, c: 0, t: 0, z: 0, z_stop: 16, level: 0 },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(jobs.getByText("Running", { exact: true })).toBeVisible();
    fireEvent.click(jobs.getByRole("button", { name: "Cancel" }));
    expect(cancelJob).toHaveBeenCalledExactlyOnceWith(job.id);

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(jobs.getByText("Cancelled", { exact: true })).toBeVisible();
    expect(jobs.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(panel.queryByRole("region", { name: "Saved Tapenade result" })).toBeNull();
    expect(panel.getByRole("button", { name: "Run and save nuclear labels" })).toBeEnabled();
  });

  const microsamPanel = () => within(screen.getByRole("region", { name: "µSAM box prompt" }));
  const readyMicrosam = async (id: import("../shared/microsam").MicrosamId = "micro-sam-vit-b-lm") =>
    ({ model_id: id, ready: true, runtime_ready: true, model_ready: true });

  it.each(["lm", "em"] as const)("removes box and save controls while detached Display projects multiple Z planes in %s", async modality => {
    const study = structuredClone(snapshot), source = study.sources[0];
    source.source_kind = "native";
    source.metadata.sample_semantics = "none";
    source.metadata.selected_series = 0;
    source.metadata.channel_dtypes = ["uint16", "uint16"];
    study.results = [];
    const bridge = api({ getSnapshot: async () => structuredClone(study),
      microsamStatus: readyMicrosam });
    let lifecycle!: Parameters<DisplayInspectorOwnerApi["onLifecycle"]>[0];
    let edit!: Parameters<DisplayInspectorOwnerApi["onEdit"]>[0];
    let binding!: DisplayInspectorBinding;
    const native: DisplayInspectorOwnerApi = {
      open: vi.fn(async (target) => {
        binding = { ...target, generation: 1 };
        lifecycle({ status: "opening", binding });
        lifecycle({ status: "open", binding });
        return binding;
      }),
      onLifecycle: listener => { lifecycle = listener; return () => {}; },
      onEdit: listener => { edit = listener; return () => {}; },
      focus: vi.fn(async () => {}), dock: vi.fn(async () => {}), revoke: vi.fn(async () => {}), publish: vi.fn(async () => {}),
    };
    vi.stubGlobal("lociDisplayInspectorOwner", native);
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const detach = await screen.findByRole("button", { name: "Detach Display" });
    await waitFor(() => expect(detach).toBeEnabled());
    fireEvent.click(detach);
    await waitFor(() => expect(native.open).toHaveBeenCalledOnce());
    const action = await openAtlasProfile(container, "micro-sam-vit-b-lm", "Segment with a box");
    if (modality === "em") fireEvent.change(screen.getByRole("combobox", { name: "µSAM checkpoint" }),
      { target: { value: "micro-sam-vit-b-em-organelles" } });
    fireEvent.click(action);
    const panel = within(await screen.findByRole("region", { name: "µSAM box prompt" }));
    expect(panel.getByRole("combobox", { name: "Microscopy" })).toHaveValue(modality);
    await waitFor(() => expect(panel.getByRole("button", { name: "Draw box" })).toBeEnabled());
    fireEvent.click(panel.getByText("Enter box coordinates"));
    for (const [name, value] of [["X start", 4], ["Y start", 5], ["X end", 14], ["Y end", 18]] as const)
      fireEvent.change(panel.getByLabelText(name), { target: { value } });
    fireEvent.change(panel.getByLabelText("X end"), { target: { value: 3 } });
    fireEvent.click(panel.getByRole("button", { name: "Apply box" }));
    expect(panel.getByText(/Enter ordered start and end/)).toBeVisible();
    expect(panel.getByLabelText("X end")).toBeVisible();
    fireEvent.change(panel.getByLabelText("X end"), { target: { value: 14 } });
    fireEvent.click(panel.getByRole("button", { name: "Apply box" }));
    expect(panel.getByText("Enter box coordinates")).toHaveFocus();
    expect(panel.getByLabelText("X end")).not.toBeVisible();
    await waitFor(() => expect(panel.getByRole("button", { name: "Preview segmentation" })).toBeEnabled());
    act(() => edit({ binding, action: { kind: "projection", value: "max" } }));
    expect(await screen.findByText(/The viewer shows a projection/)).toBeVisible();
    const projected = microsamPanel();
    expect(projected.queryByRole("button", { name: "Preview segmentation" })).toBeNull();
    expect(projected.queryByRole("button", { name: "Run box prompt" })).toBeNull();
    fireEvent.click(projected.getByRole("button", { name: "Return to box on Z 2" }));
    expect(await screen.findByText(/^XYXY \[4, 5, 14, 18\]/)).toBeVisible();
    const restored = microsamPanel();
    expect(restored.getByRole("combobox", { name: "Microscopy" })).toHaveValue(modality);
    await waitFor(() => expect(restored.getByRole("button", { name: "Preview segmentation" })).toBeEnabled());
  });

  it.each(["lm", "em-organelles"] as const)("carries a Tiny checkpoint from the Model Zoo into Analyze and keeps the box when switching in %s", async suffix => {
    const study = structuredClone(snapshot);
    const source = study.sources[0];
    source.source_kind = "native";
    source.metadata.sample_semantics = "none";
    source.metadata.selected_series = 0;
    source.metadata.channel_dtypes = ["uint16","uint16"];
    study.results = [];
    const microsamStatus = vi.fn(readyMicrosam);
    const bridge = api({getSnapshot: async () => structuredClone(study), microsamStatus});
    const execute = bridge.execute;
    bridge.execute = vi.fn(async (op, req, options) =>
      op === "microsam_segment" ? {job:{state:"cancelled"}} : execute(op, req, options));
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible");
    const action = await openAtlasProfile(container, "micro-sam-vit-b-lm", "Segment with a box");
    fireEvent.change(screen.getByRole("combobox",{ name:"µSAM checkpoint" }),{ target:{ value:`micro-sam-vit-t-${suffix}` } });
    fireEvent.click(action);
    const panel = within(await screen.findByRole("region", { name:"µSAM box prompt" }));
    await waitFor(() => expect(microsamStatus).toHaveBeenCalledWith(`micro-sam-vit-t-${suffix}`));
    expect(panel.getByRole("combobox", {name:"Microscopy"})).toHaveValue(suffix === "lm" ? "lm" : "em");
    await waitFor(() => expect(panel.getByRole("radio", {name:"Tiny"})).toBeEnabled());
    fireEvent.click(panel.getByText("Enter box coordinates"));
    for (const [field,value] of [["X start",8],["Y start",14],["X end",27],["Y end",38]] as const)
      fireEvent.change(panel.getByLabelText(field), { target: { value } });
    fireEvent.click(panel.getByRole("button", {name:"Apply box"}));
    expect(panel.getByText(/^XYXY \[8, 14, 27, 38\]/)).toBeVisible();
    await waitFor(() => expect(panel.getByRole("radio", {name:"Large"})).toBeEnabled());
    fireEvent.click(panel.getByRole("radio", {name:"Large"}));
    await waitFor(() => expect(microsamStatus).toHaveBeenCalledWith(`micro-sam-vit-l-${suffix}`));
    await waitFor(() => expect(panel.getByRole("button", {name:"Run box prompt"})).toBeEnabled());
    fireEvent.click(panel.getByRole("button", {name:"Run box prompt"}));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("microsam_segment",
      expect.objectContaining({model_id:`micro-sam-vit-l-${suffix}`,box_xyxy:[8,14,27,38]}),expect.anything()));
  });

  it.each([
    ["queued", "micro-sam-vit-b-lm"],
    ["running", "micro-sam-vit-b-lm"],
    ["queued", "micro-sam-vit-b-em-organelles"],
    ["running", "micro-sam-vit-b-em-organelles"],
  ] as const)("runs a native µSAM box, rejects an unrelated result and cancels the exact %s retry for %s", async (state, modelId) => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const study = structuredClone(snapshot), source = study.sources[0];
    source.source_kind = "native";
    source.metadata.sample_semantics = "none";
    source.metadata.selected_series = 0;
    source.metadata.channel_dtypes = ["uint16", "uint16"];
    study.results = [];
    const alternate = { ...source, id: "b".repeat(32), name: "Other source", sha256: "f".repeat(64) };
    study.sources.push(alternate);
    const em = modelId === "micro-sam-vit-b-em-organelles";
    const weights = em ? "0e08dd7bf3761df3f2440dcf74b3bc7156dd3c61ced65e838c845dd06102a7ac"
      : "ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924";
    let finishRun = () => {};
    let finishOpen: () => void = () => undefined;
    const cancelJob = vi.fn(async () => {
      const job = { ...study.jobs[0], state: "cancelled" as const };
      study.jobs = [job];
      finishRun();
      return job;
    });
    const bridge = api({
      getSnapshot: async () => structuredClone(study), cancelJob,
      microsamStatus: readyMicrosam, setupMicrosam: () => readyMicrosam(modelId), cancelMicrosamDownload: async () => false,
    });
    const original = bridge.execute;
    let attempt = 0;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "select_result") {
        const result = study.results[0];
        return new Promise(resolve => { finishOpen = () => resolve({ result,
          selection: { id: source.id, revision: 1, data: { result_id: result.id, revision_hash: result.revision_hash } },
        }); });
      }
      if (operation !== "microsam_segment") return original(operation, request, options);
      if (++attempt === 1) return { result: { ...snapshot.results[0], source_id: alternate.id } };
      if (attempt === 3) {
        const result = {
          ...snapshot.results[0], schema: "loci.research-result/v1" as const,
          source_id: source.id, source_sha256: source.sha256, kind: "microsam-box-2d", object_count: 1,
          selection: request.selection as ResearchSelection,
          arrays: { labels: { dtype: "uint32", shape: [48, 64], sha256: "7".repeat(64) } },
          microsam: { model: modelId, weights_sha256: weights, prompt: { xyxy: [8, 14, 27, 38] as [number, number, number, number] },
            mask_sha256: "9".repeat(64) },
        };
        study.results = [result];
        return { result };
      }
      study.jobs = [{
        id: "4".repeat(32), operation, request, request_key: options!.request_key!, request_hash: "5".repeat(64),
        state, progress: 0, cancel_requested: false, result_ids: [], error: null, created_at: "now", updated_at: "now",
      }];
      return new Promise((resolve, reject) => {
        finishRun = () => state === "running" ? reject(new Error("Analysis cancelled.")) : resolve({job: study.jobs[0]});
      });
    });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible");
    const action = await openAtlasProfile(container, "micro-sam-vit-b-lm", "Segment with a box");
    if (em) fireEvent.change(screen.getByRole("combobox", { name: "µSAM checkpoint" }), { target: { value: modelId } });
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(action);
    const panel = within(await screen.findByRole("region", { name: "µSAM box prompt" }));
    const button = (name: string) => panel.getByRole("button", { name });
    const viewport = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(button("Draw box")).toBeEnabled());
    fireEvent.click(button("Draw box"));
    await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"));
    const canvas = within(viewport).getByLabelText("Source image and bound annotations");
    fireEvent.pointerDown(canvas, { button: 0, clientX: 180, clientY: 140 });
    fireEvent.pointerMove(canvas, { clientX: 320, clientY: 260 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 320, clientY: 260 });
    await waitFor(() => expect(canvasContext.fillText).toHaveBeenCalledWith("µSAM box", expect.any(Number), expect.any(Number)));
    expect(panel.getByText(/^XYXY \[[1-9]/)).toBeVisible();

    fireEvent.click(panel.getByText("Enter box coordinates"));
    for (const [field, value] of [["X start", 8], ["Y start", 14], ["X end", 27], ["Y end", 38]] as const)
      fireEvent.change(panel.getByLabelText(field), { target: { value } });
    fireEvent.click(button("Apply box"));
    fireEvent.click(button("Run box prompt"));
    expect(bridge.execute).toHaveBeenCalledWith("microsam_segment", {
      source_id: source.id, source_sha256: source.sha256,
      selection: { x: 0, y: 0, width: 64, height: 48, t: 0, c: 0, z: 1, level: 0 },
      box_xyxy: [8, 14, 27, 38], ...(em ? { model_id: modelId } : {}),
    }, { request_key: expect.stringMatching(/^microsam-run:[a-f0-9-]{36}$/) });
    await panel.findByRole("alert");
    expect(panel.queryByRole("button", { name: "Open saved mask" })).toBeNull();

    await waitFor(() => expect(button("Run box prompt")).toBeEnabled());
    fireEvent.click(button("Run box prompt"));
    fireEvent.click(button("Cancel box prompt"));
    await waitFor(() => expect(cancelJob).toHaveBeenCalledExactlyOnceWith("4".repeat(32)));
    await panel.findByText("Box prompt cancelled.");
    expect(panel.queryByRole("alert")).toBeNull();
    expect(panel.queryByRole("button", { name: "Open saved mask" })).toBeNull();
    await waitFor(() => expect(button("Run box prompt")).toBeEnabled());
    fireEvent.click(button("Run box prompt"));
    fireEvent.click(await panel.findByRole("button", { name: "Open saved mask" }));
    expect(bridge.execute).toHaveBeenCalledWith("select_result", expect.objectContaining({
      result_id: study.results[0].id, revision_hash: study.results[0].revision_hash,
    }));
    fireEvent.click(screen.getByRole("button", { name: "Other source" }));
    await waitFor(() => expect(screen.getByLabelText("Active image")).toHaveTextContent("Other source"));
    await act(async () => { finishOpen(); });
    expect(bridge.execute).not.toHaveBeenCalledWith("result", expect.objectContaining({ result_id: study.results[0].id }));
    const other = microsamPanel();
    expect(other.getByRole("button", { name: "Run box prompt" })).toBeDisabled();
    expect(other.queryByText(/^XYXY \[/)).toBeNull();
  });

  it.each(["running", "queued"] as const)("shows the ovule crop and cancels the exact %s PlantSeg job", async (state) => {
    const study = structuredClone(snapshot), source = study.sources[0];
    const dimensions = {x:192, y:192, z:80, t:1, c:2};
    study.project.project_id = "3".repeat(32);
    study.results = [];
    source.source_kind = "native";
    Object.assign(source.metadata, {dimensions, levels:[{index:0, dimensions}], selected_series:1, axes:"CZYX",
      sample_semantics:"none", channel_dtypes:["uint16","uint16"],
      physical_calibration:{axes:"ZYX",unit:"nm",spacing:[235,150,150]}});
    let settle!: () => void;
    const cancelJob = vi.fn(async () => {
      Object.assign(study.jobs[0], {state:"cancelled", cancel_requested:true});
      settle();
      return study.jobs[0];
    });
    const bridge = api({getSnapshot:async () => structuredClone(study), cancelJob, setupPlantSeg:async () => null,
      plantsegStatus:async () => ({model_id:"plantseg-ovules-ds1x", platform_supported:true, model_ready:true, runtime_ready:true, ready:true})});
    const original = bridge.execute;
    bridge.execute = vi.fn(async (op, req, options) => {
      if (op !== "plantseg_segment") return original(op,req,options);
      study.jobs = [{id:"4".repeat(32), operation:op, request:req, request_key:options!.request_key!,
        request_hash:"5".repeat(64), state, progress:0, cancel_requested:false,
        result_ids:[], error:null, created_at:"now", updated_at:"now"}];
      return new Promise((resolve,reject) => {
        settle = () => state === "queued" ? resolve({job:structuredClone(study.jobs[0])}) : reject(new Error("Analysis cancelled."));
      });
    });
    const {container} = render(<ResearchWorkbench api={bridge} onBack={vi.fn()}/>);
    await screen.findByLabelText("Channel 1 visible");
    const open = await openAtlasProfile(container,"plantseg-ovules-ds1x","Segment 3D plant cells");
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    const panel = () => within(screen.getByRole("region",{name:"PlantSeg 3D plant cells"}));
    const center = await panel().findByRole("button",{name:"Use central crop"});
    await waitFor(() => expect(center).toBeEnabled());
    canvasContext.fillText.mockClear();
    fireEvent.click(center);
    await waitFor(() => expect(canvasContext.fillText).toHaveBeenCalledWith("Analysis region", expect.any(Number), expect.any(Number)));
    const segment = await panel().findByRole("button",{name:"Run and save cell labels"});
    await waitFor(() => expect(segment).toBeEnabled());
    expect(panel().getByText(/Native context 64 × 112 × 112/)).toBeVisible();
    fireEvent.click(segment);
    expect(bridge.execute).toHaveBeenCalledWith("plantseg_segment", {
      source_id:source.id, source_sha256:source.sha256, series:1,
      selection:{level:0,t:0,c:0,z:16,z_stop:64,x:48,y:48,width:96,height:96},
    }, {request_key:expect.stringMatching(/^plantseg-run:[a-f0-9-]{36}$/)});
    fireEvent.click(panel().getByRole("button",{name:"Cancel segmentation"}));
    await waitFor(() => expect(cancelJob).toHaveBeenCalledExactlyOnceWith("4".repeat(32)));
    await panel().findByText("Segmentation cancelled.");
    expect(panel().queryByRole("alert")).toBeNull();
    expect(panel().queryByRole("button",{name:"Open 3D labels"})).toBeNull();
  });

  it("refuses the PlantSeg volume action on a single native plane", async () => {
    const study = structuredClone(snapshot);
    study.sources[0].metadata.dimensions!.z = 1;
    study.sources[0].metadata.levels![0].dimensions.z = 1;
    const picker = vi.fn().mockResolvedValue(null);
    const { container } = render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(study),
      labelsImportPreview: picker })} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible");
    const action = await openAtlasProfile(container, "plantseg-ovules-ds1x", "Open volume label importer");
    expect(action).toBeDisabled();
    expect(action).toHaveAccessibleDescription(/at least two planes/);
    fireEvent.click(action);
    expect(screen.getByRole("dialog", { name: "Model Zoo" })).toBeVisible();
    expect(picker).not.toHaveBeenCalled();
  });

  it("submits only the selected native plane after leaving a volume profile on the same source", async () => {
    const picker = vi.fn().mockResolvedValue(null);
    const { container } = render(<ResearchWorkbench api={api({ labelsImportPreview: picker })} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible");
    const volume = await openAtlasProfile(container, "stardist-tapenade-3d", "Import 3D nuclear labels");
    await waitFor(() => expect(volume).toBeEnabled());
    fireEvent.click(volume);
    fireEvent.click(await screen.findByRole("button", { name: /^Import labels$/ }));
    const src = snapshot.sources[0];
    const plane = { x: 0, y: 0, width: 64, height: 48, t: 0, z: 0, c: 0, level: 0 };
    await waitFor(() => expect(picker).toHaveBeenLastCalledWith(expect.objectContaining({
      source_id: src.id, source_sha256: src.sha256, selection: { ...plane, z_stop: 3 },
    })));
    const action = await openAtlasProfile(container, "instanseg-fluorescence", "Import compartment labels");
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(action);
    fireEvent.click(await screen.findByRole("button", { name: /^Import labels$/ }));
    await waitFor(() => expect(picker).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(picker).toHaveBeenLastCalledWith(expect.objectContaining({
      source_id: src.id, source_sha256: src.sha256, selection: plane,
    })));
  });

  it("keeps label targets locked while the assistant takes and holds display ownership", async () => {
    const bridge = api();
    const execute = bridge.execute;
    const src = snapshot.sources[0];
    let holdFollow = false;
    let resumeFollow!: (value: unknown) => void;
    let savedRevision = 0;
    bridge.execute = vi.fn(async (op, args) => {
      if (op === "source_view" && holdFollow) return new Promise(resolve => { resumeFollow = resolve; });
      const out = await execute(op, args);
      if (op === "save_source_view") savedRevision = (out as { revision: number }).revision;
      return out;
    });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openAdvancedTool("Connect an assistant");
    const follow = await screen.findByRole("checkbox", { name: "Follow assistant display" });
    await waitFor(() => expect(follow).toBeEnabled());
    holdFollow = true;
    fireEvent.click(follow);
    await waitFor(() => expect(resumeFollow).toBeTypeOf("function"));
    const volume = await openAtlasProfile(container, "plantseg-ovules-ds1x", "Open volume label importer");
    const zoo = screen.getByRole("dialog", { name: "Model Zoo" });
    expect(volume).toBeDisabled();
    fireEvent.click(volume);
    expect(zoo).toBeVisible();
    await act(async () => {
      holdFollow = false;
      resumeFollow({ source_id: src.id, source_sha256: src.sha256, revision: savedRevision, state: null });
    });
    expect(follow).toBeChecked();
    fireEvent.click(within(zoo).getByRole("button", { name: /^Model Zoo$/ }));
    fireEvent.click(zoo.querySelector('article[data-model-id="instanseg-fluorescence"] .model-zoo-card__select')!);
    const plane = within(zoo).getByRole("button", { name: "Import compartment labels" });
    expect(plane).toBeDisabled();
    fireEvent.click(plane);
    expect(zoo).toBeVisible();
    fireEvent.click(within(zoo).getByRole("button", { name: "Close Model Zoo" }));
    fireEvent.click(follow);
    await waitFor(() => expect(follow).not.toBeChecked());
    expect(await openAtlasProfile(container, "plantseg-ovules-ds1x", "Open volume label importer")).toBeEnabled();
  });

  it("ends source preparation after a load failure even when its error is dismissed", async () => {
    const bridge = api();
    const execute = bridge.execute;
    let rejectLoad!: (reason: Error) => void;
    const load = new Promise<never>((_resolve, reject) => { rejectLoad = reject; });
    bridge.execute = vi.fn((operation, request) => operation === "viewer_defaults" ? load : execute(operation, request));
    const { container } = await act(async () => render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />));
    expect(bridge.execute).toHaveBeenCalledWith("viewer_defaults", expect.objectContaining({ source_id: snapshot.sources[0].id }));
    const emptyCanvas = within(container.querySelector<HTMLElement>(".research-empty-canvas-content")!);
    expect(emptyCanvas.getByRole("heading", { name: "Preparing image…" })).toBeVisible();
    await act(async () => { rejectLoad(new Error("Native image is inaccessible.")); });
    expect(emptyCanvas.getByRole("heading", { name: "Image unavailable" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Native image is inaccessible.");
    expect(screen.queryByText("Loading the selected source.")).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Image unavailable" })).toBeVisible();
    await selectHistoryResult();
    await waitFor(() => expect(document.querySelector(`[data-result-id="${snapshot.results[0].id}"]`)).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByRole("heading", { name: "Image unavailable" })).not.toBeInTheDocument();
  });

  it("clears a source preparation failure when switching sources and retrying the original", async () => {
    const second = { ...snapshot.sources[0], id: "e".repeat(32), sha256: "f".repeat(64), name: "Second" };
    const bridge = api({ getSnapshot: async () => ({ ...snapshot, sources: [...snapshot.sources, second] }) });
    const execute = bridge.execute;
    let fail = true;
    let finishRetry!: () => void;
    const retry = new Promise<void>((resolve) => { finishRetry = resolve; });
    bridge.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_defaults" && request.source_id === snapshot.sources[0].id) {
        if (fail) throw new Error("Native image is inaccessible.");
        await retry;
      }
      return execute(operation, request);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByRole("heading", { name: "Image unavailable" });
    fireEvent.click(screen.getByRole("button", { name: /Second/ }));
    await screen.findByLabelText("Image viewer: Second");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /Specimen/ }));
    expect(await screen.findByRole("heading", { name: "Preparing image…" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => { finishRetry(); });
    expect(await screen.findByLabelText("Image viewer: Specimen")).toBeVisible();
  });

  it("does not mistake an unrelated action error for a pending source load failure", async () => {
    const bridge = api({ sessionState: vi.fn().mockRejectedValue(new Error("Session recovery could not be inspected.")) });
    const execute = bridge.execute;
    let finishLoad!: () => void;
    const load = new Promise<void>((resolve) => { finishLoad = resolve; });
    bridge.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_defaults") await load;
      return execute(operation, request);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Session recovery could not be inspected.");
    expect(await screen.findByRole("heading", { name: "Preparing image…" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Image unavailable" })).not.toBeInTheDocument();
    await act(async () => { finishLoad(); });
    await screen.findByLabelText("Image viewer: Specimen");
    expect(screen.getByRole("alert")).toHaveTextContent("Session recovery could not be inspected.");
  });

  it("does not claim loading after preparation finishes without display channels", async () => {
    const bridge = api();
    const execute = bridge.execute;
    bridge.execute = vi.fn(async (operation, request) => operation === "viewer_defaults"
      ? { source_id: snapshot.sources[0].id, source_sha256: snapshot.sources[0].sha256, channels: [] }
      : execute(operation, request));
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("source_view", { source_id: snapshot.sources[0].id }));
    expect(await screen.findByRole("heading", { name: "Image unavailable" })).toBeVisible();
    expect(screen.getByText("No image view is available for this source.")).toBeVisible();
    expect(screen.queryByText("Loading the selected source.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps one complete channel editor and provides a model prerequisite route without changing scientific settings", async () => {
    const bridge = api({ importModel: vi.fn() });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Specimen");
    expect(screen.queryByRole("group", { name: "Channel display controls" })).not.toBeInTheDocument();
    await openTool("Analyze", "Model");
    expect(await screen.findByRole("heading", { name: "No model packages in this study." })).toBeVisible();
    expect(screen.queryByLabelText("Model threshold")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import model package…" })).toBeEnabled();
    fireEvent.click(screen.getByText("Package requirements"));
    expect(screen.getByText("For local import, supply the model files and reference tensors together.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Open Segment & measure" }));
    expect(await screen.findByLabelText("Segmentation model")).toHaveValue("classical");
    expect(bridge.importModel).not.toHaveBeenCalled();
    expect(bridge.execute).not.toHaveBeenCalledWith("run", expect.anything());
  });

  it("opens correction prerequisites and returns to methods without executing an edit", async () => {
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue({ ...snapshot, results: [] }) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Annotate", "Correction");
    expect(await screen.findByText("Select a segmentation result to edit its labels or ROIs.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Undo revision" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Segment & measure" }));
    expect(await screen.findByLabelText("Segmentation model")).toHaveValue("classical");
    expect(bridge.execute).not.toHaveBeenCalledWith("correction_apply", expect.anything());
  });
  function exportDraftFixture(indexed = false, excluded = false) {
    const sourceB = { ...snapshot.sources[0], id: "e".repeat(32), sha256: "f".repeat(64), name: "Second specimen" };
    const resultA = { ...snapshot.results[0], source_sha256: snapshot.sources[0].sha256, review: { disposition: "reviewed" as const } };
    const resultB = { ...resultA, id: "1".repeat(32), revision_hash: "2".repeat(64), source_id: sourceB.id, source_sha256: sourceB.sha256,
      review: { disposition: excluded ? "excluded" as const : "reviewed" as const },
      ...(indexed ? { schema: "loci.research-result/v2" as const, arrays: { image: { shape: [48, 64] } } } : {}) };
    const study = { ...snapshot, project: { ...snapshot.project, project_id: "draft-study" }, sources: [snapshot.sources[0], sourceB], results: [resultA, resultB] };
    const groups = study.results.filter((entry) => !excluded || entry.id === resultA.id).map((entry, index) => ({
      id: `group-${entry.id}`, name: `Group ${index === 0 ? "A" : "B"}`, result_id: entry.id, revision_hash: entry.revision_hash,
      source_id: entry.source_id, source_sha256: entry.source_sha256, included_count: 1,
    }));
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      const exact = study.results.find((entry) => entry.id === request.result_id) ?? resultA;
      if (operation === "view") return { image: "data:image/png;base64,view" };
      if (operation === "result") return resultPage(request, study.results, [{ label: 1, area: 22 }]);
      if (operation === "result_view") return resultView(exact);
      if (operation === "population_group_list") return { groups: groups.filter((entry) => !request.result_id || entry.result_id === request.result_id) };
      if (operation === "population_query") {
        const summary = { metric: "measure", count: 1, missing_count: 0, min: 22, max: 22, mean: 22, median: 22 };
        const log = { min: Math.log10(22), max: Math.log10(22), values: [Math.log10(22)] };
        return { schema: "loci.population/v1", scatter_log10: { x: log, y: log }, result_id: exact.id, revision_hash: exact.revision_hash, source_id: exact.source_id,
          source_sha256: exact.source_sha256, metrics: [{ id: "measure", label: "Area", kind: "area", unit: "um^2" }],
          query: { ...request, x_metric: "measure", y_metric: "measure", sort: null }, total_count: 1, filtered_count: 1,
          accounting: { filter_excluded_count: 0, filter_missing_count: 0, scatter_missing_count: 0, metric_missing_counts: { measure: 0 } },
          rows: [{ label: 1, values: { measure: 22 }, centroid_index: [2, 3], index_axes: "YX" }], selected: null,
          scatter: { points: [{ label: 1, x: 22, y: 22 }], total_count: 1, displayed_count: 1, sampled: false, sampling: "all" },
          histogram: { metric: "measure", edges: [22, 22], counts: [1], finite_count: 1, missing_count: 0, endpoints: "left-closed-right-open-last-closed" },
          summaries: { x: summary, y: summary }, membership_sha256: "4".repeat(64), query_sha256: "5".repeat(64) };
      }
      if (operation === "large_result_view") return { result_id: exact.id, revision_hash: exact.revision_hash,
        image: "data:image/png;base64,result", region: request.region, shape: [48, 64], image_shape: [48, 64], step: 1 };
      return {};
    });
    const planDataExport = vi.fn(async (request: ScientificExportRequest): Promise<ScientificExportPreview> => ({ plan_json: JSON.stringify(request), plan: {
      schema: "loci.data-export-plan/v1", plan_sha256: "3".repeat(64), request, purpose: request.purpose,
      source_count: request.bindings.length, result_count: request.bindings.length, total_count: request.bindings.length,
      selected_count: request.bindings.length, measurement_count: request.bindings.length, group_count: groups.length, membership_count: groups.length,
      declared_replicate_count: 0, unassigned_source_count: request.bindings.length, mixed_units: false, units: [],
      results: request.bindings.map((binding) => ({ result_id: binding.result_id, revision_hash: binding.revision_hash, source_id: binding.source_id,
        name: binding.result_id === resultA.id ? "Result A" : "Result B", review_status: binding.result_id === resultB.id && excluded ? "excluded" : "reviewed",
        total_count: 1, selected_count: 1, measurement_count: 1, group_count: binding.group_ids.length, preview: [] })),
    } }));
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(study), execute, planDataExport,
      exportDataPackage: vi.fn(), cancelDataExport: vi.fn().mockResolvedValue({ cancelled: true }) });
    return { bridge, study, resultA, resultB, execute, planDataExport };
  }
  const exportPanel = () => within(screen.getByRole("region", { name: "Export scientific data" }));
  const exportChoice = (name: string, value: string) => fireEvent.change(exportPanel().getByRole("combobox", { name }), { target: { value } });
  const exactExportChoices = () => within(exportPanel().getByRole("group", { name: "Exact result revisions" }));

  it("focuses Analyze without remounting invalid input drafts or changing the image scope", async () => {
    const bridge=api();
    const {container}=render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze","Analyze");
    const threshold=screen.getByLabelText("Threshold");
    const segmentation=screen.getByLabelText("Segmentation input");
    await waitFor(()=>expect(segmentation).toBeEnabled());
    fireEvent.change(segmentation,{target:{value:"1"}});
    fireEvent.change(threshold,{target:{value:"-1.2e"}});
    const canvas=container.querySelector(".research-canvas")!;
    const viewer=container.querySelector(".image-viewport")!;
    const camera=viewer.getAttribute("data-camera");
    const toggle=screen.getByRole("button",{name:"Focus panel"});
    toggle.focus(); fireEvent.click(toggle);
    expect(screen.getByRole("button",{name:"Show image"})).toBe(toggle);
    expect(toggle).toHaveFocus(); expect(toggle).toHaveAttribute("aria-pressed","true");
    expect(canvas).toHaveAttribute("hidden");
    expect(screen.getByLabelText("Threshold")).toBe(threshold);
    expect(threshold).toHaveValue("-1.2e");
    expect(segmentation).toHaveValue("1");
    expect(screen.getByRole("button",{name:"Run recipe"})).toBeDisabled();
    fireEvent.click(toggle);
    expect(canvas).not.toHaveAttribute("hidden");
    expect(container.querySelector(".image-viewport")).toBe(viewer);
    expect(viewer).toHaveAttribute("data-camera",camera);
    expect(threshold).toHaveValue("-1.2e");
    fireEvent.click(toggle);
    await openTool("View","Display");
    expect(canvas).not.toHaveAttribute("hidden");
    expect(screen.queryByRole("button",{name:"Show image"})).not.toBeInTheDocument();
    await openTool("Analyze","Analyze");
    expect(screen.getByRole("button",{name:"Focus panel"})).toHaveAttribute("aria-pressed","false");
    expect(bridge.execute).not.toHaveBeenCalledWith("run_recipe",expect.anything());
    expect(bridge.reviewResult).not.toHaveBeenCalled(); expect(bridge.exportResult).not.toHaveBeenCalled();
  });

  it("preserves the active analysis owner and exact request while focusing and returning", async () => {
    const bridge=api(); const original=bridge.execute;
    let finishRun!:()=>void;
    bridge.execute=vi.fn(async(operation,request,options)=>{
      if(operation==="run_recipe") return new Promise(resolve=>{finishRun=()=>resolve({});});
      return original(operation,request,options);
    });
    const {container}=render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze","Analyze");
    const segmentation=screen.getByLabelText("Segmentation input");
    await waitFor(()=>expect(segmentation).toBeEnabled());
    fireEvent.change(segmentation,{target:{value:"1"}});
    fireEvent.click(screen.getByRole("button",{name:"Run recipe"}));
    await waitFor(()=>expect(finishRun).toBeDefined());
    const request=vi.mocked(bridge.execute).mock.calls.find(([operation])=>operation==="run_recipe")![1];
    fireEvent.click(screen.getByRole("button",{name:"Focus panel"}));
    expect(container.querySelector(".research-canvas")).toHaveAttribute("hidden");
    expect(screen.getByLabelText("Segmentation input")).toBe(segmentation);
    expect(segmentation).toBeDisabled(); expect(segmentation).toHaveValue("1");
    expect(screen.getByRole("button",{name:"Running…"})).toBeDisabled();
    fireEvent.click(screen.getByRole("button",{name:"Show image"}));
    expect(segmentation).toBeDisabled();
    expect(vi.mocked(bridge.execute).mock.calls.filter(([operation])=>operation==="run_recipe")).toHaveLength(1);
    expect(request).toEqual(expect.objectContaining({source_id:snapshot.sources[0].id,selection:expect.objectContaining({c:1,t:0,z:1})}));
    await act(async()=>finishRun());
    await waitFor(()=>expect(screen.getByRole("button",{name:"Run recipe"})).toBeEnabled());
  });

  it("focuses Review and Export without replacing rows, draft controls or a prepared exact plan", async () => {
    const {bridge,resultA,planDataExport}=exportDraftFixture();
    const {container}=render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult(); await openTool("Results","Info");
    const review=screen.getByRole("region",{name:"Result details"});
    const canvas=container.querySelector(".research-canvas")!;
    const viewer=screen.getByAltText("Exact selected result revision");
    const imageStyle=viewer.parentElement!.getAttribute("style");
    const frame=container.querySelector(".research-image-frame")!;
    const position=[frame.scrollLeft,frame.scrollTop];
    fireEvent.click(screen.getByRole("button",{name:"Focus panel"}));
    expect(screen.getByRole("region",{name:"Result details"})).toBe(review);
    expect(screen.getByText("Quantitative summary")).toBeVisible();
    fireEvent.click(screen.getByRole("button",{name:"Show image"}));
    fireEvent.click(screen.getByRole("button",{name:"Export"}));
    exportChoice("Data export purpose","provisional");
    const purpose=screen.getByLabelText("Data export purpose");
    fireEvent.click(exportPanel().getByRole("button",{name:"Preview data"}));
    await waitFor(()=>expect(exportPanel().getByRole("button",{name:"Export data package…"})).toBeEnabled());
    const prepared=exportPanel().getByRole("heading",{name:"Prepared scope"});
    const bindings=exportPanel().getByLabelText("Exact prepared export bindings").textContent;
    fireEvent.click(screen.getByRole("button",{name:"Focus panel"}));
    expect(screen.getByLabelText("Data export purpose")).toBe(purpose);
    expect(purpose).toHaveValue("provisional");
    expect(exportPanel().getByRole("heading",{name:"Prepared scope"})).toBe(prepared);
    expect(exportPanel().getByLabelText("Exact prepared export bindings")).toHaveTextContent(resultA.revision_hash);
    expect(canvas).toHaveAttribute("hidden");
    fireEvent.click(screen.getByRole("button",{name:"Show image"}));
    expect(exportPanel().getByRole("heading",{name:"Prepared scope"})).toBe(prepared);
    expect(exportPanel().getByLabelText("Exact prepared export bindings").textContent).toBe(bindings);
    expect(exportPanel().getByRole("button",{name:"Export data package…"})).toBeEnabled();
    expect(screen.getByAltText("Exact selected result revision")).toBe(viewer);
    expect(viewer.parentElement).toHaveAttribute("style",imageStyle);
    expect([frame.scrollLeft,frame.scrollTop]).toEqual(position);
    expect(canvas).not.toHaveAttribute("hidden");
    expect(planDataExport).toHaveBeenCalledOnce();
    expect(bridge.cancelDataExport).not.toHaveBeenCalled();
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    expect(bridge.exportResult).not.toHaveBeenCalled();
    expect(bridge.exportDataPackage).not.toHaveBeenCalled();
  });

  it.each([false, true])("preserves export draft through cross-source inspection, null recovery and tab return (indexed %s)", async (indexed) => {
    const { bridge, resultA, resultB, planDataExport, execute } = exportDraftFixture(indexed);
    const { container } = await act(async () => render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />));
    const inspectorElement = container.querySelector<HTMLElement>(".research-inspector")!;
    const inspector = within(inspectorElement);
    const layers = container.querySelector<HTMLElement>("#research-layer-stack")!;
    // Navigation between the indexed inspector and the recovery card can remount this panel.
    const exportElement = () => inspectorElement.querySelector<HTMLElement>(".scientific-data-export")!;
    const panel = () => within(exportElement());
    type RevisionIdentity = Pick<typeof resultA, "id" | "revision_hash">;
    const revisionRow = (result: RevisionIdentity) => exportElement().querySelector<HTMLElement>(
      `.scientific-data-export__choice-row[data-export-result-id="${result.id}"][data-revision-hash="${result.revision_hash}"]`,
    )!;
    const revisionChoice = (result: RevisionIdentity) => within(revisionRow(result)).getByRole("checkbox");
    const groupChoice = (letter: string) => panel().getByLabelText(`Group ${letter}, 1 objects`, { selector: 'input[type="checkbox"]' });
    const exportButton = () => panel().getByText("Export data package…", { selector: "button" });
    const choice = (name: string, value: string) => fireEvent.change(panel().getByLabelText(name, { selector: "select" }), { target: { value } });
    const section = (name: "Details" | "Export") => within(container.querySelector<HTMLElement>(".research-result-sections")!).getByRole("button", { name });
    const open = (tool: "Info" | "Display") => {
      chooseTool(container.querySelector<HTMLElement>('nav[aria-label="Task groups"]')!, tool === "Info" ? "Results" : "View", tool);
    };
    const history = layers.querySelector<HTMLElement>(`button[data-result-id="${resultA.id}"]`)!;
    expect(history).toBeEnabled();
    await act(async () => { fireEvent.click(history); });
    open("Info");
    fireEvent.click(section("Export"));
    expect(exportElement()).toHaveAccessibleName("Export scientific data");
    expect(exportElement()).toBeVisible();
    choice("Data export result scope", "study");
    fireEvent.click(revisionChoice(resultB));
    choice("Data export purpose", "provisional");
    await act(async () => { choice("Data export object scope", "groups"); });
    for (const letter of ["A", "B"]) fireEvent.click(groupChoice(letter));
    const preview = () => act(async () => { fireEvent.click(panel().getByText("Preview data", { selector: "button" })); });
    await preview();
    expect(exportButton()).toBeEnabled();
    await act(async () => {
      fireEvent.click(within(revisionRow(resultB)).getByRole("button", { name: /^Inspect result:/ }));
    });
    const expectBSelected = () => expect(layers.querySelector(`button[data-result-id="${resultB.id}"]`)).toHaveAttribute("aria-pressed", "true");
    expectBSelected();
    expect(document.querySelector(`[data-result-id="${resultA.id}"]`)).toBeNull();
    expect(execute).toHaveBeenCalledWith("result", expect.objectContaining({ result_id: resultB.id }));
    const assertDraft = () => {
      const currentPanel = panel();
      expect(exportElement()).toHaveAccessibleName("Export scientific data");
      expect(exportElement()).toBeVisible();
      expect(currentPanel.getByLabelText("Data export result scope", { selector: "select" })).toHaveValue("study");
      expect(currentPanel.getByLabelText("Data export purpose", { selector: "select" })).toHaveValue("provisional");
      expect(currentPanel.getByLabelText("Data export object scope", { selector: "select" })).toHaveValue("groups");
      for (const result of [resultA, resultB]) expect(revisionChoice(result)).toBeChecked();
      for (const letter of ["A", "B"]) expect(groupChoice(letter)).toBeChecked();
    };
    assertDraft();
    if (!indexed) {
      fireEvent.click(section("Details"));
      expect(inspector.getByText("Quantitative summary")).toBeVisible();
      expect(inspector.queryByRole("region", { name: "Export scientific data" })).not.toBeInTheDocument();
      await act(async () => { fireEvent.click(section("Export")); });
      assertDraft();
    }
    expect(exportButton()).toBeDisabled();
    await act(async () => { fireEvent.click(within(layers).getByText("Original image", { selector: "button" })); });
    const recovery = within(inspector.getByLabelText("Results on this image"));
    assertDraft();
    await act(async () => { fireEvent.click(recovery.getByRole("button", { name: new RegExp(`Revision ${resultB.revision_hash.slice(0, 8)}$`) })); });
    expectBSelected();
    assertDraft();
    await preview();
    expect(exportButton()).toBeEnabled();
    expect(planDataExport.mock.calls.at(-1)![0]).toEqual({ purpose: "provisional", bindings: [resultA, resultB].map((entry) => ({
      result_id: entry.id, revision_hash: entry.revision_hash, source_id: entry.source_id, source_sha256: entry.source_sha256,
      subset: "groups", group_ids: [`group-${entry.id}`],
    })) });
    open("Display");
    open("Info");
    // Returning to Info mounts a fresh panel. Wait for the group receipt on the stable inspector.
    await waitFor(() => {
      expect(exportElement()).toBeInTheDocument();
      expect(groupChoice("A")).toBeInTheDocument();
      expect(groupChoice("B")).toBeInTheDocument();
    }, { container: inspectorElement });
    assertDraft();
    expect(exportButton()).toBeDisabled();
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    expect(bridge.exportDataPackage).not.toHaveBeenCalled();
  });

  it("withholds the old quantitative preview while loading another exact revision", async () => {
    const active = structuredClone(snapshot);
    const second = { ...active.results[0], id: "9".repeat(32), revision_hash: "0".repeat(64), object_count: 9 };
    active.results.push(second);
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active) });
    const original = bridge.execute;
    let releaseRows!: () => void;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "result" && request.result_id === second.id) return new Promise((resolve) => {
        releaseRows = () => resolve({ result: second, measurements: [{ label: 9, measure: 99, measure_kind: "area", measure_unit: "µm²" }] });
      });
      if (operation === "result_view" && request.result_id === second.id) return resultView(second);
      return original(operation, request, options);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult(/^Segmentation, 1 object,/i);
    await openTool("Results", "Info");
    expect(screen.getByText("Quantitative summary")).toBeVisible();
    fireEvent.click(document.querySelector<HTMLButtonElement>(`button[data-result-id="${second.id}"]`)!);
    await waitFor(() => expect(releaseRows).toBeDefined());
    expect(screen.getByText("Loading measurements…")).toBeVisible();
    expect(screen.queryByText(/No preview measurements/)).toBeNull();
    expect(screen.queryByText("Quantitative summary")).not.toBeInTheDocument();
    const review=within(screen.getByRole("region", { name: "Result details" }));
    expect(within(review.getByText("Technical identity").closest("details")!).getByText(second.revision_hash)).toBeInTheDocument();
    await act(async () => releaseRows());
    expect(await screen.findByText("Quantitative summary")).toBeVisible();
    expect(screen.getByText(/Showing 1 of 9 objects/)).toBeVisible();
    expect(screen.queryByText("Mean Area")).not.toBeInTheDocument();
    expect(screen.queryByText("99", { selector: ".research-stat-value" })).not.toBeInTheDocument();
    fireEvent.click(review.getByText(/^Preview rows/));
    expect(within(review.getByRole("grid")).getByRole("gridcell", { name: "99" })).toBeVisible();
  });

  it("retains export choices after a failed preview, retries exact bindings and returns new history selections to Review", async () => {
    const { bridge, resultA, resultB, planDataExport } = exportDraftFixture();
    planDataExport.mockRejectedValueOnce(new Error("Synthetic preview unavailable"));
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Results", "Info");
    expect(screen.getByText("Quantitative summary")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Export scientific data" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    exportChoice("Data export result scope", "study");
    fireEvent.click(exactExportChoices().getAllByRole("checkbox")[1]);
    exportChoice("Data export purpose", "provisional");
    fireEvent.click(exportPanel().getByRole("button", { name: "Preview data" }));
    expect(await exportPanel().findByRole("alert")).toHaveTextContent("Synthetic preview unavailable");
    expect(screen.getByRole("combobox", { name: "Data export purpose" })).toHaveValue("provisional");
    fireEvent.click(exportPanel().getByRole("button", { name: "Preview data" }));
    await waitFor(() => expect(exportPanel().getByRole("button", { name: "Export data package…" })).toBeEnabled());
    expect(planDataExport).toHaveBeenLastCalledWith({ purpose: "provisional", bindings: [resultA, resultB].map((entry) => ({
      result_id: entry.id, revision_hash: entry.revision_hash, source_id: entry.source_id, source_sha256: entry.source_sha256,
      subset: "all", group_ids: [],
    })) }, expect.any(String));
    // A direct history selection is a new review task, even after preparing an export.
    fireEvent.click(document.querySelector<HTMLButtonElement>(`button[data-result-id="${resultA.id}"]`)!);
    await waitFor(() => expect(screen.getByRole("button", { name: "Details" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByText("Quantitative summary")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByRole("combobox", { name: "Data export purpose" })).toHaveValue("provisional");
    expect(exportPanel().getByRole("button", { name: "Export data package…" })).toBeDisabled();
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    expect(bridge.exportDataPackage).not.toHaveBeenCalled();
  });

  it("hands a batch selection to Export tables once without marking any provisional result", async () => {
    const { bridge, resultA, resultB, study, planDataExport } = exportDraftFixture();
    const results: ResearchResult[] = study.results;
    results[1] = { ...resultB, review: { disposition: "pending" } };
    await act(async () => { render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />); });
    await selectHistoryResult();
    await openTool("Results", "Study", "summary");
    const controls = within(document.querySelector<HTMLElement>(".study-summary-export")!);
    expect(controls.getByRole("button", { name: "Select all" })).toBeVisible();
    fireEvent.click(controls.getByRole("button", { name: "Select all" }));
    fireEvent.click(controls.getByRole("button", { name: "Export tables…" }));
    const preview = exportPanel();
    expect(preview.getByLabelText("Data export purpose")).toHaveValue("provisional");
    expect(preview.getByLabelText("Data export result scope")).toHaveValue("study");
    for (const box of exactExportChoices().getAllByRole("checkbox")) expect(box).toBeChecked();
    expect(preview.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    fireEvent.click(preview.getByRole("button", { name: "Preview data" }));
    await preview.findByText("Prepared scope");
    const request = planDataExport.mock.calls[0][0];
    expect(request.purpose).toBe("provisional");
    expect(request.bindings.map(binding => [binding.result_id, binding.revision_hash])).toEqual(
      [resultA, resultB].map(row => [row.id, row.revision_hash]));
    expect(bridge.reviewResult).not.toHaveBeenCalled();
  });

  it("keeps excluded review state during explicit provisional recovery and group creation navigation", async () => {
    const { bridge, resultB, study } = exportDraftFixture(false, true);
    await act(async () => { render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />); });
    await selectHistoryResult();
    await openTool("Results", "Info");
    const sections = within(await screen.findByRole("group", { name: "Result sections" }));
    fireEvent.click(sections.getByRole("button", { name: "Export" }));
    exportChoice("Data export result scope", "study");
    fireEvent.click(exactExportChoices().getAllByRole("checkbox")[1]);
    const preview = exportPanel();
    expect(preview.queryByRole("button", { name: "Preview data" })).toBeNull();
    expect(preview.queryByRole("button", { name: "Export data package…" })).toBeNull();
    const bundle = screen.getByText("Result bundle", { selector: "summary" });
    expect(bundle.parentElement).not.toHaveAttribute("open");
    fireEvent.click(bundle);
    expect(bundle.parentElement).toHaveAttribute("open");
    expect(preview.getByText("Reviewed export requires researcher approval for each selected result.")).toBeVisible();
    expect(preview.getByRole("button", { name: /^Inspect unreviewed result: Second specimen/ })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Inspect pending/ })).not.toBeInTheDocument();
    fireEvent.click(preview.getByRole("button", { name: "Use provisional data" }));
    fireEvent.click(preview.getByRole("button", { name: "Preview data" }));
    await waitFor(() => expect(preview.getByRole("button", { name: "Export data package…" })).toBeEnabled());
    expect(preview.getByRole("heading", { name: "Result B, excluded" })).toBeVisible();
    expect(bridge.planDataExport).toHaveBeenLastCalledWith(expect.objectContaining({ purpose: "provisional" }), expect.any(String));
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "Exact result revisions" }).querySelector<HTMLElement>(`[data-export-result-id="${resultB.id}"][data-revision-hash="${resultB.revision_hash}"]`)!).getByRole("button", { name: /^Inspect result:/ }));
    await waitFor(() => expect(document.querySelector(`[data-result-id="${resultB.id}"]`)).toHaveAttribute("aria-pressed", "true"));
    exportChoice("Data export object scope", "groups");
    fireEvent.click(await exportPanel().findByRole("checkbox", { name: "Group A, 1 objects" }));
    fireEvent.click(await exportPanel().findByRole("button", { name: "Create group in Statistics & objects" }));
    await screen.findByRole("table", { name: "Population object table" });
    const population = within(screen.getByRole("region", { name: "Object population explorer" }));
    fireEvent.click(population.getByRole("button", { name: "Export data" }));
    const restored = exportPanel();
    expect(restored.getByRole("combobox", { name: "Data export result scope" })).toHaveValue("study");
    expect(restored.getByRole("combobox", { name: "Data export purpose" })).toHaveValue("provisional");
    expect(restored.getByRole("combobox", { name: "Data export object scope" })).toHaveValue("groups");
    for (const input of exactExportChoices().getAllByRole("checkbox")) expect(input).toBeChecked();
    expect(await restored.findByRole("checkbox", { name: "Group A, 1 objects" })).toBeChecked();
    expect(await restored.findByRole("button", { name: "Create group in Statistics & objects" })).toBeEnabled();
    expect(study.results[1].review?.disposition).toBe("excluded");
    expect(bridge.reviewResult).not.toHaveBeenCalled();
  });

  it("navigates Samples to an explicit cross-source revision, preserves CSV drafts, and invalidates Apply after metadata changes", async () => {
    const first = { ...snapshot.results[0], source_sha256: snapshot.sources[0].sha256 };
    const secondSource = { ...snapshot.sources[0], id: "7".repeat(32), sha256: "8".repeat(64), name: "Second specimen" };
    const parent = { ...first, id: "1".repeat(32), revision_hash: "2".repeat(64), source_id: secondSource.id,
      source_sha256: secondSource.sha256, created_at: "2026-10-22T00:00:00Z", review: { disposition: "reviewed" } };
    const child = { ...parent, id: "3".repeat(32), revision_hash: "4".repeat(64), parent_id: parent.id,
      kind: "corrected-labels", review: { disposition: "pending" } };
    const initialSample = { study: "Study", sample: "Field B", condition: "Control", biological_replicate: "R1" };
    let current: ResearchSnapshot = { ...snapshot, project: { project_id: "9".repeat(32), title: "Study" },
      sources: [...snapshot.sources, secondSource], results: [first, parent, child],
      samples: [{ id: secondSource.id, revision: 1, data: initialSample }] };
    const csv = `source_id,study,sample,condition\n${secondSource.id},Study,Field B,Treatment\n`;
    const preview: SampleSheetPreview = { schema: "loci.sample-sheet-preview/v1", study_id: current.project.project_id!, csv_text: csv,
      preview_sha256: "a".repeat(64), bindings: {}, errors: [], can_apply: true,
      rows: [{ row_number: 2, source_id: secondSource.id, before: initialSample, after: { ...initialSample, condition: "Treatment" }, match: "matched", issues: [] }] };
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return { image: "data:image/png;base64,view" };
      if (operation === "sample_sheet_preview") return preview;
      if (operation === "result") return resultPage(request, current.results);
      if (operation === "result_view") return resultView(current.results.find((row) => row.id === request.result_id)!);
      if (operation === "sample") {
        current = { ...current, samples: [{ id: secondSource.id, revision: 2, data: request.data as typeof initialSample }] };
        return {};
      }
      return {};
    });
    const bridge = api({ getSnapshot: vi.fn(async () => current), execute });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study", "samples");
    const sheet = within(screen.getByRole("region", { name: "Sample sheet" }));
    const editor = sheet.getByRole("textbox", { name: "Sample sheet CSV" });
    fireEvent.change(editor, { target: { value: csv } });
    fireEvent.click(sheet.getByRole("button", { name: "Preview sample sheet" }));
    await sheet.findByRole("region", { name: "Sample sheet before and after" });
    expect(sheet.getByRole("button", { name: /^Apply (?:sample sheet|to 1 image)$/ })).toBeEnabled();
    const sourceRow = container.querySelector<HTMLTableRowElement>(`tr[data-source-id="${secondSource.id}"]`)!;
    const resultDetails = within(sourceRow).getByText("Results (2)").closest("details")!;
    resultDetails.open = true; fireEvent(resultDetails, new Event("toggle"));
    const target = sourceRow.querySelector<HTMLElement>(`li[data-result-id="${child.id}"]`)!;
    fireEvent.click(within(target).getByRole("button", { name: "Inspect result" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("result", expect.objectContaining({ result_id: child.id })));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: child.id })));
    expect(screen.getByLabelText("Active image")).toHaveTextContent(secondSource.name);
    const rail = container.querySelector(".research-sources")!;
    expect(rail.querySelectorAll('button[data-source-id][aria-selected="true"]')).toHaveLength(1);
    expect(rail.querySelector(`button[data-source-id="${secondSource.id}"][aria-current="true"]`))
      .toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(container.querySelector(`button[data-result-id="${child.id}"]`)).toHaveAttribute("aria-pressed", "true"));
    expect(execute).not.toHaveBeenCalledWith("result", expect.objectContaining({ result_id: parent.id }));
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    for (const operation of ["sample", "run_recipe", "sample_sheet_apply", "intensity_preview", "intensity_save", "study_correction_effect"])
      expect(execute.mock.calls.map(([name]) => name)).not.toContain(operation);
    await openTool("Results", "Study", "samples");
    expect(screen.getByRole("textbox", { name: "Sample sheet CSV" })).toBe(editor); expect(editor).toHaveValue(csv);
    expect(sheet.getByRole("button", { name: /^Apply (?:sample sheet|to 1 image)$/ })).toBeEnabled();
    fireEvent.click(within(sourceRow).getByRole("button", { name: "Edit metadata" }));
    expect(await screen.findByText("Choose a result to see details or export.")).toBeVisible();
    const metadata = screen.getByText("Study metadata", { exact: true }).closest("details")!;
    metadata.open = true;
    fireEvent.change(within(metadata).getByRole("textbox", { name: "condition" }), { target: { value: "Updated condition" } });
    fireEvent.click(within(metadata).getByRole("button", { name: "Save metadata" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("sample", expect.objectContaining({
      id: secondSource.id, source_id: secondSource.id, expected_revision: 1,
    })));
    await openTool("Results", "Study", "samples");
    expect(editor).toHaveValue(csv);
    expect(sheet.getByRole("button", { name: /^Apply (?:sample sheet|to 1 image)$/ })).toBeDisabled();
    expect(screen.getByText(/CSV or study metadata changed/)).toBeVisible();
  });

  it("rejects a Samples revision removed while its cross-source display is still loading", async () => {
    const first = { ...snapshot.results[0], source_sha256: snapshot.sources[0].sha256 };
    const secondSource = { ...snapshot.sources[0], id: "7".repeat(32), sha256: "8".repeat(64), name: "Deferred specimen" };
    const target = { ...first, id: "1".repeat(32), revision_hash: "2".repeat(64), source_id: secondSource.id,
      source_sha256: secondSource.sha256 };
    let current = { ...snapshot, sources: [...snapshot.sources, secondSource], results: [first, target] };
    let releaseDefaults!: () => void;
    const pendingDefaults = new Promise<void>((resolve) => { releaseDefaults = resolve; });
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return { image: "data:image/png;base64,view" };
      if (operation === "result") return resultPage(request, current.results);
      if (operation === "result_view") return resultView(current.results.find((row) => row.id === request.result_id)!);
      if (operation === "sample") { current = { ...current, results: [first] }; return {}; }
      return {};
    });
    const bridge = api({ getSnapshot: vi.fn(async () => current), execute });
    const ordinaryExecute = bridge.execute;
    bridge.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_defaults" && request.source_id === secondSource.id) await pendingDefaults;
      return ordinaryExecute(operation, request);
    });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study", "samples");
    const row = container.querySelector<HTMLTableRowElement>(`tr[data-source-id="${secondSource.id}"]`)!;
    const details = within(row).getByText("Results (1)").closest("details")!; details.open = true; fireEvent(details, new Event("toggle"));
    fireEvent.click(within(row).getByRole("button", { name: "Inspect result" }));
    await waitFor(() => expect(screen.getByLabelText("Active image")).toHaveTextContent(secondSource.name));
    expect(execute).not.toHaveBeenCalledWith("result", expect.objectContaining({ result_id: target.id }));
    screen.getByText("Study metadata", { exact: true }).closest("details")!.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Save metadata" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This exact result revision is no longer available");
    await act(async () => releaseDefaults());
    await waitFor(() => expect(screen.getByLabelText(`Image viewer: ${secondSource.name}`)).toHaveAttribute("data-prepared", "true"));
    expect(execute).not.toHaveBeenCalledWith("result", expect.objectContaining({ result_id: target.id }));
    expect(execute).not.toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: target.id }));
    await openTool("Results", "Study", "samples");
    expect(within(container.querySelector<HTMLTableRowElement>(`tr[data-source-id="${secondSource.id}"]`)!).getByText("No results")).toBeVisible();
  });

  it("cancels an abandoned Samples navigation and keeps ordinary exact export inspection working", async () => {
    const { bridge, study, resultA, resultB, execute } = exportDraftFixture();
    let releaseDefaults!: () => void;
    const pendingDefaults = new Promise<void>((resolve) => { releaseDefaults = resolve; });
    const ordinaryExecute = bridge.execute;
    bridge.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_defaults" && request.source_id === resultB.source_id) await pendingDefaults;
      return ordinaryExecute(operation, request);
    });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study", "samples");
    const taskGroups = within(screen.getByRole("navigation", { name: "Task groups" }));
    const inspector = within(container.querySelector<HTMLElement>(".research-inspector")!);
    const row = container.querySelector<HTMLTableRowElement>(`tr[data-source-id="${resultB.source_id}"]`)!;
    const details = within(row).getByText("Results (1)").closest("details")!; details.open = true; fireEvent(details, new Event("toggle"));
    fireEvent.click(within(row).getByRole("button", { name: "Inspect result" }));
    await waitFor(() => expect(screen.getByLabelText("Active image")).toHaveTextContent("Second specimen"));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_defaults",
      expect.objectContaining({ source_id: resultB.source_id })));
    expect(await inspector.findByRole("heading", { name: "Details & export" })).toBeVisible();
    fireEvent.click(taskGroups.getByRole("button", { name: "View" }));
    await act(async () => releaseDefaults());
    await waitFor(() => expect(screen.getByLabelText("Image viewer: Second specimen")).toHaveAttribute("data-prepared", "true"));
    expect(execute).not.toHaveBeenCalledWith("result", expect.objectContaining({ result_id: resultB.id }));
    fireEvent.click(container.querySelector<HTMLButtonElement>(`button[data-source-id="${study.sources[0].id}"]`)!);
    await selectHistoryResult();
    fireEvent.click(taskGroups.getByRole("button", { name: "Results" }));
    const sections = within(inspector.getByRole("group", { name: "Result sections" }));
    fireEvent.click(sections.getByRole("button", { name: "Export" }));
    exportChoice("Data export result scope", "study");
    fireEvent.click(await exportPanel().findByRole("button", { name: /^Inspect result: Second specimen/ }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("result", expect.objectContaining({ result_id: resultB.id })));
    await waitFor(() => expect(container.querySelector(`button[data-result-id="${resultB.id}"]`)).toHaveAttribute("aria-pressed", "true"));
    expect(execute).toHaveBeenCalledWith("result", expect.objectContaining({ result_id: resultA.id }));
    expect(screen.queryByText(/The exact selected study revision changed/)).not.toBeInTheDocument();
  });

  it("gives Study distinct sections and retains drafts, linked image and focus across navigation", async () => {
    const bridge = api();
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study", "samples");
    expect(screen.getByRole("tablist", { name: "Study sections" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "Corrections" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Sample sheet" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Experiment intensity" })).not.toBeInTheDocument();
    const csv = screen.getByLabelText("Sample sheet CSV");
    fireEvent.change(csv, { target: { value: "source_id,study,sample,condition\na,Study,A,Control" } });
    fireEvent.click(screen.getByRole("tab", { name: "Intensity" }));
    const declaration = screen.getByRole("textbox", { name: "Shared channel declaration" });
    fireEvent.change(declaration, { target: { value: "Recorded channel draft" } });
    const canvas = container.querySelector(".research-canvas")!;
    expect(canvas).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Focus study" }));
    expect(canvas).not.toBeVisible();
    expect(screen.getByText("Linked image:", { exact: false })).toHaveTextContent("Specimen");
    expect(screen.getByRole("main", { name: "Research workspace" })).toHaveClass("is-study-focused");
    fireEvent.click(screen.getByRole("tab", { name: "Batch" }));
    fireEvent.change(screen.getByLabelText("Study recipe name"), { target: { value: "Batch draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Show image" }));
    expect(container.querySelector(".research-canvas")).toBe(canvas);
    expect(canvas).toBeVisible();
    await openTool("View", "Display");
    await openTool("Results", "Study", "intensity");
    expect(screen.getByRole("textbox", { name: "Shared channel declaration" })).toBe(declaration);
    expect(declaration).toHaveValue("Recorded channel draft");
    fireEvent.click(screen.getByRole("tab", { name: "Samples" }));
    expect(screen.getByLabelText("Sample sheet CSV")).toBe(csv);
    expect(csv).toHaveValue("source_id,study,sample,condition\na,Study,A,Control");
    fireEvent.click(screen.getByRole("tab", { name: "Batch" }));
    expect(screen.getByLabelText("Study recipe name")).toHaveValue("Batch draft");
    expect(bridge.submitBatch).not.toHaveBeenCalled();
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    const operations = vi.mocked(bridge.execute).mock.calls.map(([operation]) => operation);
    for (const operation of ["run_recipe", "sample_sheet_apply", "intensity_preview", "intensity_save", "study_correction_effect"])
      expect(operations).not.toContain(operation);
  });

  it("opens the intensity section with the exact reviewed revision from Details & export", async () => {
    const result = { ...snapshot.results[0], source_sha256: snapshot.sources[0].sha256, review: { disposition: "reviewed" as const } };
    const study = { ...snapshot, results: [result] };
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return { image: "data:image/png;base64,view" };
      if (operation === "result") return resultPage(request, study.results);
      if (operation === "result_view") return resultView(result);
      if (operation === "intensity_catalog") return { schema: "loci.experiment-intensity-catalog/v1", results: [{
        result_id: result.id, revision_hash: result.revision_hash, source_id: result.source_id, descriptors: [],
      }] };
      return {};
    });
    render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(study), execute })} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Results", "Info");
    expect(execute).not.toHaveBeenCalledWith("intensity_catalog", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Compare intensity" }));
    expect(screen.getByRole("tab", { name: "Intensity" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("checkbox", { name: /^Intensity result: Specimen/ })).toBeChecked();
    await waitFor(() => expect(execute).toHaveBeenCalledWith("intensity_catalog", { result_ids: [result.id] }));
    fireEvent.click(screen.getByRole("tab", { name: "Samples" }));
    expect(screen.queryByRole("region", { name: "Experiment intensity" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Intensity" }));
    expect(screen.getByRole("checkbox", { name: /^Intensity result: Specimen/ })).toBeChecked();
    expect(execute).not.toHaveBeenCalledWith("intensity_save", expect.anything());
  });

  it("retains an immutable intensity report across study sections and rechecks current inputs on return", async () => {
    const source = snapshot.sources[0];
    const result = { ...snapshot.results[0], source_sha256: source.sha256, review: { disposition: "reviewed" as const } };
    const sample = { study: "Study", sample: "Field", condition: "Control", biological_replicate: "R1", plate: null, well: null };
    const study = { ...snapshot, project: { ...snapshot.project, project_id: "1".repeat(32) }, results: [result],
      samples: [{ id: source.id, revision: 1, data: sample }] };
    const mean = -0.12345678901234568;
    const report: IntensityReport = { schema: "loci.experiment-intensity-report/v1", report_hash: "e".repeat(64),
      created_at: "2026-10-21T00:01:00Z", software: { engine: "0.2.0", implementation: { kind: "source", sha256: "7".repeat(64) } }, result_ids: [result.id],
      endpoint: { schema: "loci.intensity-endpoint/v1", kind: "raw-channel-intensity", statistic: "mean", unit: "source-intensity", compartment: "object" },
      declaration: { channel: "Declared stored channel", acquisition_context: "Recorded acquisition", rationale: "Recorded comparison rationale" },
      bindings: [{ result_id: result.id, source_id: source.id, revision_hash: result.revision_hash, source_sha256: source.sha256,
        descriptor: { id: "raw.mean", label: "Raw mean", kind: "intensity", statistic: "mean", unit: "source-intensity", channel: "Raw" }, source: { name: source.name } }],
      observations: [{ result_id: result.id, label: 1, value: mean, status: "value" }],
      images: [{ ...sample, result_id: result.id, source_id: source.id, revision_hash: result.revision_hash,
        object_count: 1, valid_object_count: 1, null_object_count: 0, missing_object_count: 0, mean, included: true, reason: "included" }],
      replicates: [{ condition: "Control", biological_replicate: "R1", mean, image_count: 1, valid_image_count: 1, object_count: 1, valid_object_count: 1 }],
      conditions: [{ condition: "Control", mean, sd: null, object_count: 1, valid_object_count: 1, image_count: 1, valid_image_count: 1,
        declared_replicate_count: 1, valid_replicate_count: 1, unassigned_image_count: 0 }],
      audit: [{ result_id: result.id, source_id: source.id, review_disposition: "reviewed", reason: "included" }], aggregation: {} };
    let inputsCurrent = true;
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return { image: "data:image/png;base64,view" };
      if (operation === "result") return resultPage(request, study.results);
      if (operation === "result_view") return resultView(result);
      if (operation === "intensity_list") return { reports: [{ id: "e".repeat(32), created_at: report.created_at, endpoint: report.endpoint, declaration: report.declaration }] };
      if (operation === "intensity_get") return { report, report_id: "e".repeat(32), status: { current: inputsCurrent,
        changes: inputsCurrent ? [] : [{ result_id: result.id, reason: "changed: review" }] } };
      return {};
    });
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(study), execute, planIntensityExport: vi.fn() });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const toolScope = (await screen.findByRole("navigation", { name: "Task groups" })).parentElement!;
    await openTool("Results", "Study", "intensity", toolScope);
    const intensity = within(screen.getByRole("region", { name: "Experiment intensity" }));
    const sections = within(screen.getByRole("tablist", { name: "Study sections" }));
    intensity.getByText(/Saved intensity reports \(/).closest("details")!.open = true;
    fireEvent.click(await intensity.findByRole("button", { name: /^Open saved intensity report 1: Declared stored channel/ }));
    const saved = await intensity.findByRole("region", { name: "Saved intensity report" });
    const reportQueries = within(saved);
    await reportQueries.findByText("Current inputs match this saved report.");
    fireEvent.click(sections.getByRole("tab", { name: "Samples" }));
    expect(saved).not.toBeVisible();
    const statusReads = execute.mock.calls.filter(([operation]) => operation === "intensity_get").length;
    inputsCurrent = false;
    await openTool("View", "Display", "batch", toolScope);
    expect(execute.mock.calls.filter(([operation]) => operation === "intensity_get")).toHaveLength(statusReads);
    await openTool("Results", "Study", "intensity", toolScope);
    expect(intensity.getByRole("region", { name: "Saved intensity report" })).toBe(saved);
    await reportQueries.findByText("Current inputs differ. Saved values remain unchanged.");
    const table = reportQueries.getByRole("table", { name: "Condition means, source-intensity units" });
    const exactValue = within(table).getByLabelText("Exact value");
    exactValue.closest("details")!.open = true;
    expect(exactValue).toHaveTextContent(String(mean));
    expect(exactValue).toBeVisible();
    expect(execute).not.toHaveBeenCalledWith("intensity_preview", expect.anything());
    expect(execute).not.toHaveBeenCalledWith("intensity_save", expect.anything());
    reportQueries.getByText(/Image means & inclusion reasons/).closest("details")!.open = true;
    fireEvent.click(reportQueries.getByRole("button", { name: /^Inspect result: Specimen/ }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("result_view", expect.objectContaining({
      result_id: result.id, labels: true,
    })));
    expect(saved).not.toBeVisible();
    await openTool("Results", "Study", "intensity", toolScope);
    expect(intensity.getByRole("region", { name: "Saved intensity report" })).toBe(saved);
    expect(bridge.reviewResult).not.toHaveBeenCalled();
  });

  it("opens Study from the selected correction and sends only its exact direct parent/child pair", async () => {
    const parent = { ...snapshot.results[0], source_sha256: snapshot.sources[0].sha256,
      arrays: { labels: { sha256: "1".repeat(64), shape: [3, 48, 64], dtype: "uint32" } } };
    const child = { ...parent, id: "e".repeat(32), revision_hash: "f".repeat(64), kind: "corrected-labels", parent_id: parent.id };
    const study = { ...snapshot, results: [parent, child], samples: [{ id: snapshot.sources[0].id, revision: 1,
      data: { study: "Study", sample: "Field", condition: "Control", biological_replicate: "R1" } }] };
    const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return Promise.resolve({ image: "data:image/png;base64,view" });
      if (operation === "result") return Promise.resolve(resultPage(request, study.results));
      if (operation === "result_view") return Promise.resolve(resultView(request.result_id === child.id ? child : parent));
      return Promise.resolve({});
    });
    render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(study), execute })} onBack={vi.fn()} />);
    await selectHistoryResult(/Corrected segmentation/);
    await openTool("Results", "Info");
    fireEvent.click(screen.getByRole("button", { name: "Show experiment effect" }));
    expect(await screen.findByRole("region", { name: "Experiment effect" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Corrections" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("After correction revision")).toHaveValue(child.id);
    fireEvent.click(screen.getByRole("tab", { name: "Samples" }));
    fireEvent.click(screen.getByRole("tab", { name: "Corrections" }));
    expect(screen.getByLabelText("After correction revision")).toHaveValue(child.id);
    fireEvent.click(screen.getByRole("button", { name: "Calculate experiment effect" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("study_correction_effect", {
      before_result_ids: [parent.id], after_result_ids: [child.id], value: "measure",
    }));
  });
  it("recovers an annotation draft across task groups and incompatible tools with its exact save scope", async () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const execute = vi.fn(async (operation: string) => operation === "annotate_source" ? {
      source_id: snapshot.sources[0].id, source_sha256: snapshot.sources[0].sha256,
      revision: 1, annotations: [], can_undo: true, can_redo: false,
    } : {});
    const bridge = api({ execute });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Annotate", "Annotate");
    fireEvent.click(screen.getByRole("button", { name: "Distance" }));
    await waitFor(() => expect(screen.getByLabelText("Image viewer: Specimen")).toHaveAttribute("data-prepared", "true"));
    for (const coordinate of [100, 200]) {
      const canvas = screen.getByLabelText("Source image and bound annotations");
      fireEvent.pointerDown(canvas, { button: 0, clientX: coordinate, clientY: coordinate });
      fireEvent.pointerUp(canvas, { button: 0, clientX: coordinate, clientY: coordinate });
    }
    fireEvent.change(screen.getByLabelText("Annotation label"), { target: { value: "Unfinished distance" } });
    expect(screen.getByRole("button", { name: "Save annotation" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    fireEvent.click(screen.getByRole("button", { name: "Annotate" }));
    expect(screen.getByRole("button", { name: "Distance" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Save annotation" })).toBeEnabled();
    expect(screen.getByLabelText("Annotation label")).toHaveValue("Unfinished distance");
    fireEvent.click(screen.getByRole("button", { name: "Polygon" }));
    expect(screen.getByRole("button", { name: "Save annotation" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Distance" }));
    fireEvent.click(screen.getByRole("button", { name: "Save annotation" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("annotate_source", expect.objectContaining({
      source_id: snapshot.sources[0].id, source_sha256: snapshot.sources[0].sha256, expected_revision: 0,
      annotation: expect.objectContaining({ kind: "line", z: 1, t: 0, label: "Unfinished distance", points: expect.arrayContaining([
        expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
      ]) }),
    })));
  });
  it("restores a kept annotation draft to its exact Z and T without creating an annotation", async () => {
    const projectId = "a".repeat(32);
    const original = snapshot.sources[0];
    const dimensions = { ...original.metadata.dimensions!, t: 2 };
    const source = { ...original, metadata: { ...original.metadata, dimensions, levels: [{ index: 0, dimensions }] } };
    const kept: AnnotationDraftList = { owner: "owner", revision: 0, staleCount: 0, drafts: [{
      id: "kept-draft", revision: 0, draft: { sourceId: source.id, sourceSha256: source.sha256,
        mode: "general", tool: "line", z: 2, t: 1, points: [{ x: 3, y: 4 }, { x: 5, y: 6 }],
        fields: { ...DEFAULT_ANNOTATION_DRAFT_FIELDS, label: "Kept distance" } },
    }] };
    const annotationDrafts = vi.fn().mockResolvedValue(kept);
    const bridge = api({ annotationDrafts, getSnapshot: vi.fn().mockResolvedValue({
      ...snapshot, project: { ...snapshot.project, project_id: projectId }, sources: [source],
    }) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Annotate", "Annotate");
    fireEvent.click(await screen.findByText("Kept drafts for this image (1)"));
    fireEvent.click(screen.getByRole("button", { name: "Restore Distance, Z 3, T 2" }));
    expect(await screen.findByText(/Unfinished draft, Z 3, T 2. Kept locally/)).toBeVisible();
    expect(screen.getByLabelText("Annotation label")).toHaveValue("Kept distance");
    expect(screen.getByRole("button", { name: "Save annotation" })).toBeEnabled();
    expect(annotationDrafts).toHaveBeenCalledWith({ action: "list", projectId, sourceId: source.id, sourceSha256: source.sha256 });
    expect(vi.mocked(bridge.execute).mock.calls.some(([operation]) => operation === "annotate_source")).toBe(false);
  });

  it("recovers plane drafts without applying their points to another plane or replacement document", async () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const bridge = api();
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Annotate", "Annotate");
    const annotations = () => within(container.querySelector<HTMLElement>(".source-annotations")!);
    const point = () => annotations().getByLabelText("Point", { selector: "button" });
    const save = () => annotations().getByRole("button", { name: "Save annotation" });
    fireEvent.click(point());
    const viewport = await within(container.querySelector<HTMLElement>("#research-image-stage")!).findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"), { container: viewport });
    const canvas = within(viewport).getByLabelText("Source image and bound annotations");
    fireEvent.pointerDown(canvas, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 100, clientY: 100 });
    expect(save()).toBeEnabled();
    const plane = within(container.querySelector<HTMLElement>('[aria-label="Annotation plane"]')!).getByLabelText("Z plane");
    fireEvent.change(plane, { target: { value: "2" } });
    expect(save()).toBeDisabled();
    fireEvent.change(plane, { target: { value: "1" } });
    expect(save()).toBeEnabled();
    const menu = within(container.querySelector<HTMLElement>(".workbench-file-menu")!);
    fireEvent.click(menu.getByText("File"));
    await act(async () => { fireEvent.click(menu.getByRole("button", { name: "Open study" })); });
    expect(bridge.openStudy).toHaveBeenCalledOnce();
    expect(point()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(point());
    expect(save()).toBeDisabled();
  });

  it.each([
    ["Kidney section", false],
    ["Kidney section.ome", false],
    ["Renal atlas", true],
  ])("shows the study breadcrumb only when it distinguishes the image in %s", async (title, distinct) => {
    const file = "Kidney section.ome.tiff";
    const study = {
      ...snapshot,
      project: { ...snapshot.project, title },
      sources: [{ ...snapshot.sources[0], name: file }],
    };
    const { container } = render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(study) })} onBack={vi.fn()} />);
    const activeImage = await screen.findByLabelText("Active image");
    expect(activeImage).toHaveTextContent(file);
    const documentHeader = container.querySelector(".workbench-document");
    expect(documentHeader?.getAttribute("data-loci-help") ?? documentHeader?.getAttribute("title")).toBe(title);
    expect(container.querySelector(".workbench-study-title")?.textContent ?? null).toBe(distinct ? title : null);
  });

  it.each(["win32", "darwin"])("keeps the image and one panel in a split %s view and restores wide preferences", async platform => {
    const size = Object.assign(new EventTarget(), { matches: false });
    const original = window.matchMedia;
    vi.stubGlobal("loci", { platform });
    vi.stubGlobal("matchMedia", (query: string) =>
      query.includes("979px") ? size : original?.(query) ?? Object.assign(new EventTarget(), { matches: false }));
    onTestFinished(() => { vi.unstubAllGlobals(); });

    const { container } = render(<ResearchWorkbench api={api()} onBack={vi.fn()} />);
    const images = await screen.findByRole("button", { name: "Hide image list" });
    const tools = screen.getByRole("button", { name: "Hide tools panel" });
    const stage = container.querySelector("#research-image-stage")!;
    const list = container.querySelector("#research-image-list")!;
    const inspector = container.querySelector("#research-tools-pane")!;
    const resize = (matches: boolean) => act(() => {
      size.matches = matches;
      size.dispatchEvent(new Event("change"));
    });
    fireEvent.click(images);
    resize(true);
    expect(stage.closest("main")).toHaveAttribute("data-compact-panels", "true");
    expect(inspector).toHaveAttribute("hidden");
    expect(list).toHaveAttribute("hidden");
    fireEvent.keyDown(document.body, { key: "[", ctrlKey: true });
    expect(list).not.toHaveAttribute("hidden");
    expect(images).toHaveFocus();
    fireEvent.keyDown(document.body, { key: "]", ctrlKey: true });
    expect(tools).toHaveFocus();
    expect(list).toHaveAttribute("hidden");
    expect(inspector).not.toHaveAttribute("hidden");
    expect(stage).not.toHaveAttribute("hidden");
    fireEvent.click(tools);
    expect(inspector).toHaveAttribute("hidden");
    resize(false);
    expect(inspector).not.toHaveAttribute("hidden");
    expect(list).toHaveAttribute("hidden");
    expect(container.querySelector("#research-image-stage")).toBe(stage);
    const control = inspector.querySelector<HTMLElement>("button:not([disabled])")!;
    control.focus();
    resize(true);
    expect(control).toHaveFocus();
    expect(inspector).not.toHaveAttribute("hidden");
  });

  it("keeps the source and inspector mounted through layout shortcuts and tool search", async () => {
    const { container } = render(<ResearchWorkbench api={api()} onBack={vi.fn()} />);
    const sourceToggle = await screen.findByRole("button", { name: "Hide image list" });
    const toolsToggle = screen.getByRole("button", { name: "Hide tools panel" });
    const rail = container.querySelector("#research-image-list")!;
    const inspector = container.querySelector("#research-tools-pane")!;
    const stage = container.querySelector("#research-image-stage")!;
    fireEvent.keyDown(document.body, { key: "[", metaKey: true });
    expect(rail).toHaveAttribute("hidden");
    expect(sourceToggle).toHaveFocus();
    fireEvent.keyDown(document.body, { key: "]", metaKey: true });
    expect(inspector).toHaveAttribute("hidden");
    expect(toolsToggle).toHaveFocus();
    expect(stage).not.toHaveAttribute("hidden");
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    const search = await screen.findByRole("combobox", { name: "Search all tools" });
    expect(search).toHaveFocus();
    expect(inspector).not.toHaveAttribute("hidden");
    fireEvent.keyDown(search, { key: "]", metaKey: true });
    expect(inspector).not.toHaveAttribute("hidden");
    fireEvent.keyDown(search, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "3", metaKey: true });
    expect(screen.getByRole("combobox", { name: "Analyze tool" })).toBeVisible();
    fireEvent.click(sourceToggle);
    expect(rail).not.toHaveAttribute("hidden");
    expect(container.querySelector("#research-image-stage")).toBe(stage);
    const layers = screen.getByRole("button", { name: "Layers & results" });
    const result = container.querySelector("[data-result-id]")!;
    fireEvent.click(layers);
    expect(result.parentElement).toHaveAttribute("hidden");
    fireEvent.click(layers);
    expect(container.querySelector("[data-result-id]")).toBe(result);
  });

  it("shows readable result and review state while rejecting contradictory review receipts", async () => {
    const active = structuredClone(snapshot);
    active.results[0].review = { disposition: "reviewed" };
    active.results.push({ ...active.results[0], id: "e".repeat(32), revision_hash: "f".repeat(64),
      review: { disposition: "reviewed", revision_hash: "stale" } as never });
    render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(active) })} onBack={vi.fn()} />);
    const first = await screen.findByRole("button", { name: /reviewed review$/ });
    expect(first).toHaveAttribute("data-review-state", "reviewed");
    expect(first).toHaveTextContent("1 object, Reviewed");
    expect(first).toHaveAttribute("data-result-id", active.results[0].id);
    expect(first).not.toHaveTextContent(active.results[0].revision_hash);
    expect(first.title).not.toContain(active.results[0].id);
    const second = screen.getByRole("button", { name: /pending review$/ });
    expect(second).toHaveAttribute("data-review-state", "pending");
    expect(second).toHaveTextContent("1 object");
    expect(second).not.toHaveTextContent("To review");
    expect(second).toHaveAccessibleDescription("Unreviewed");
    expect(second).not.toHaveTextContent("Reviewed");
  });

  it.each([
    ["annotation-reference", "Frozen annotation reference", "Frozen reference"],
    ["annotation-agreement", "Annotation agreement", "Agreement report"],
  ])("presents %s as a report rather than an empty segmentation", async (kind, title, summary) => {
    const active = structuredClone(snapshot);
    active.sources[0].source_kind = "native";
    const reportGeometry = { axes: "YX", unit: "pixel", frame: "image",
      affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
    const parent = active.results[0];
    const reportResult = { ...parent, id: "e".repeat(32), revision_hash: "f".repeat(64),
      kind, object_count: 0, parent_id: parent.id,
      source_sha256: active.sources[0].sha256, geometry: reportGeometry,
      selection: { x: 0, y: 0, width: 64, height: 48, c: 0, z: 0, t: 0, level: 0 },
      arrays: { image: { shape: [48, 64] }, labels: { shape: [48, 64] } } };
    active.results.push(reportResult);
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active), execute: vi.fn(async (operation, request) => {
      if (operation === "result") return resultPage(request, active.results);
      if (operation === "result_view") return { ...resultView(reportResult, "z", 0, [48, 64]), geometry: reportGeometry };
      return {};
    }) });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const row = await screen.findByRole("button", { name: `${title}, ${summary}, pending review` });
    expect(row).toHaveTextContent(summary);
    expect(row).not.toHaveTextContent("To review");
    expect(row).toHaveTextContent("Derived from Segmentation (1 object)");
    expect(row).not.toHaveTextContent("0 objects");
    expect(row).not.toHaveTextContent("Edited from");
    await waitFor(() => expect(row).toBeEnabled());
    expect(screen.getByRole("button", { name: "Segmentation, 1 object, pending review" })).toBeEnabled();
    fireEvent.click(row);
    await waitFor(() => expect(row).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(container.querySelector(".result-source-count")).toHaveTextContent(summary));
    expect(reportResult.object_count).toBe(0);
    await openTool("Analyze", "Analyze");
    const actions = within(screen.getByRole("group", { name: "Selected result workflow" }));
    expect(actions.queryByRole("button", { name: "Statistics & objects" })).toBeNull();
    expect(actions.getByRole("button", { name: "Details & export" })).toBeVisible();
    expect(screen.queryByText("No measurements yet.")).toBeNull();
    expect(bridge.execute).toHaveBeenCalledWith("result", { result_id: reportResult.id, offset: 0, limit: 200 });
  });

  it("identifies measurements on shared outlines by channel in Layers and Study, retaining repeat identities", async () => {
    const active = structuredClone(snapshot);
    const source = active.sources[0];
    source.metadata.channel_names = ["Reporter A", "Reporter B"];
    active.results = [1, 0, 1].map((c, i) => ({
      ...active.results[0], id: String(i + 1).repeat(32), kind: "external-labels",
      revision_hash: String(i + 1).repeat(64), created_at: "2026-10-22T04:05:06Z",
      selection: { level: 0, c, t: 0, z: 0, x: 0, y: 0, width: 64, height: 48 },
      label_import: { file_name: "outlines.tif", producer: null, format: "TIFF", profile: "scalar-native-yx/v1",
        source_sha256: source.sha256, file_sha256: "a".repeat(64),
        original_dtype: "uint32", shape: [48, 64] },
    }));
    render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(active) })} onBack={vi.fn()} />);
    const single = await screen.findByRole("button", { name: /^outlines\.tif \(Imported labels\), C1 Reporter A, 1 object,/ });
    expect(single).toHaveTextContent("C1 Reporter A");
    expect(single.getAttribute("data-result-id")).toBe(active.results[1].id);
    for (const i of [1, 2]) {
      const repeated = screen.getByRole("button", { name: new RegExp(`^outlines.*C2 Reporter B, Result ${i},`) });
      expect(repeated.getAttribute("data-result-id")).toBe(active.results[(i - 1) * 2].id);
    }
    await openTool("Results", "Study");
    const workspace = within(screen.getByRole("region", { name: "Study workspace" }));
    expect(workspace.getByRole("button", { name: /^Mark outlines.*C1 Reporter A.*reviewed$/ })).toBeVisible();
    expect(workspace.getAllByRole("button", { name: /^Mark outlines.*C2 Reporter B, Result .*reviewed$/ })).toHaveLength(2);
  });

  it("names imported layers by file and disambiguates repeated imports of the same name", async () => {
    const active = structuredClone(snapshot);
    active.results = ["boundary.tif", "objects.tif", "boundary.tif"].map((file_name, i) => ({
      ...active.results[0], id: String(i + 1).repeat(32), kind: "external-labels", parent_id: null,
      revision_hash: String(i + 1).repeat(64), created_at: `2026-10-22T04:05:0${i}Z`,
      label_import: { file_name, producer: null, format: "TIFF", profile: "scalar-native-yx/v1",
        source_sha256: active.sources[0].sha256, file_sha256: "a".repeat(64),
        original_dtype: "uint32", shape: [48, 64] as [number, number] },
    }));
    render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(active) })} onBack={vi.fn()} />);
    const objects = await screen.findByRole("button", { name: /^objects\.tif \(Imported labels\), 1 object,/ });
    expect(objects.querySelector(".research-result-kind")).toHaveTextContent("objects.tif");
    expect(objects).toHaveTextContent("Imported labels (Unknown producer)");
    expect(objects).not.toHaveTextContent("Created ");
    const boundaries = screen.getAllByRole("button", { name: /^boundary\.tif \(Imported labels\), Created / });
    expect(new Set(boundaries.map(b => b.getAttribute("aria-label"))).size).toBe(2);
    await openTool("Results", "Study");
    const workspace = within(screen.getByRole("region", { name: "Study workspace" }));
    for (const [role, name] of [["button", /^Mark boundary\.tif.*reviewed$/], ["checkbox", /^Select boundary\.tif/]] as const) {
      if (role === "checkbox") fireEvent.click(workspace.getByRole("tab", { name: "Summary" }));
      const choices = workspace.getAllByRole(role, { name });
      expect(choices).toHaveLength(2);
      expect(new Set(choices.map(choice => choice.getAttribute("aria-label"))).size).toBe(2);
      for (const choice of choices) {
        expect(choice).toHaveAccessibleName(/Created .+Specimen, 1 object/);
        expect(choice.closest(".study-revision")).toHaveTextContent("boundary.tif");
      }
    }
    const chosen = workspace.getByRole("checkbox", { name: /^Select objects\.tif/ });
    expect(chosen).toHaveAttribute("data-study-result", active.results[1].id);
    expect(chosen).toHaveAttribute("data-study-revision", active.results[1].revision_hash);
  });

  it("distinguishes a saved workflow run from a direct run with identical counts", async () => {
    const study = structuredClone(snapshot);
    const direct = { ...study.results[0], source_sha256: study.sources[0].sha256 };
    const workflow = { ...direct, id: "2".repeat(32), revision_hash: "3".repeat(64) };
    study.results = [direct, workflow];
    const job: ResearchJob = {
      id: "4".repeat(32), operation: "workflow_run", request_key: "run", request_hash: "5".repeat(64),
      state: "succeeded", progress: 1, cancel_requested: false, result_ids: [workflow.id], error: null,
      created_at: workflow.created_at, updated_at: workflow.created_at,
      request: { task_request: { source_id: workflow.source_id, source_sha256: workflow.source_sha256, workflow_revision: 2 } },
    };
    study.jobs = [job, { ...job, id: "6".repeat(32), result_ids: [direct.id], state: "failed" }];
    const { container } = render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(study) })} onBack={vi.fn()} />);
    const row = (id: string) => container.querySelector<HTMLButtonElement>(`[data-result-id="${id}"]`);
    await waitFor(() => expect(row(workflow.id)).toHaveTextContent("Workflow v2"));
    expect(row(workflow.id)).toHaveAccessibleName(/Workflow v2/);
    expect(row(direct.id)).not.toHaveTextContent("Workflow");
  });

  it("distinguishes duplicate result rows with stable visible labels and selects exact revisions", async () => {
    const active = structuredClone(snapshot);
    const first = { ...active.results[0], created_at: "2026-10-22T04:05:06Z" };
    const second = { ...first, id: "e".repeat(32), revision_hash: "f".repeat(64) };
    const later = { ...first, id: "1".repeat(32), revision_hash: "2".repeat(64), created_at: "2026-10-22T04:05:07Z" };
    const corrected = { ...first, id: "3".repeat(32), revision_hash: "4".repeat(64), kind: "corrected-labels", parent_id: second.id };
    // Reverse the equal-time pair: ordinal identity must not depend on array order.
    active.results = [second, first, later, corrected];
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active), execute: vi.fn(async (operation, request) => {
      const exact = active.results.find((item) => item.id === request.result_id);
      if (operation === "result") return resultPage(request, active.results, [{ label: 1, area: exact === second ? 33 : 22 }]);
      if (operation === "result_view" && exact) return resultView(exact);
      return {};
    }) });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const rows = () => [first, second, later, corrected].map((result) => container.querySelector<HTMLButtonElement>(`[data-result-id="${result.id}"]`)!);
    await waitFor(() => expect(rows()[0]).toBeEnabled());
    const [firstRow, secondRow, laterRow, correctedRow] = rows();
    expect(firstRow).toHaveTextContent("Result 1");
    expect(secondRow).toHaveTextContent("Result 2");
    expect(laterRow).toHaveTextContent("Created ");
    expect(correctedRow).not.toHaveTextContent("Created ");
    expect(correctedRow).toHaveTextContent("Edited from Segmentation, Result 2");
    expect(new Set([firstRow, secondRow, laterRow].map((row) => row.getAttribute("aria-label"))).size).toBe(3);
    for (const [index, row] of [firstRow, secondRow, laterRow].entries()) {
      const discriminator = row.querySelector(".research-result-meta")!.textContent!;
      expect(row.getAttribute("aria-label")).toContain(discriminator);
      expect(row).not.toHaveTextContent(active.results[index].id);
      expect(row).not.toHaveTextContent(active.results[index].revision_hash);
    }
    fireEvent.click(screen.getByRole("button", { name: secondRow.getAttribute("aria-label")! }));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("result", { result_id: second.id, offset: 0, limit: 200 }));
    await waitFor(() => expect(secondRow).toHaveAttribute("aria-pressed", "true"));
    expect(firstRow).toHaveAttribute("aria-pressed", "false");
    await openTool("Analyze", "Analyze");
    expect(await screen.findByText("33", { exact: true })).toBeVisible();
    expect(bridge.execute).toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: second.id }));
  });

  it("uses an ordinal when duplicate results have no valid recorded time", async () => {
    const active = structuredClone(snapshot);
    active.results.push({ ...active.results[0], id: "e".repeat(32), revision_hash: "f".repeat(64), created_at: "unavailable" });
    render(<ResearchWorkbench api={api({ getSnapshot: vi.fn().mockResolvedValue(active) })} onBack={vi.fn()} />);
    expect(await screen.findByRole("button", { name: /^Segmentation, Result 1,/ })).toHaveTextContent("Result 1");
    expect(screen.getByRole("button", { name: /^Segmentation, Result 2,/ })).toHaveTextContent("Result 2");
    expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument();
  });

  it("waits for initial restoration before a native image command and ignores duplicate commands", async () => {
    let finishRestore!: (value: ResearchSnapshot) => void;
    let finishOpen!: (value: ResearchSnapshot) => void;
    const openImages = vi.fn(() => new Promise<ResearchSnapshot>((resolve) => { finishOpen = resolve; }));
    const bridge = api({ openImages, getSnapshot: vi.fn(() => new Promise<ResearchSnapshot>((resolve) => { finishRestore = resolve; })) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    act(() => { expect(dispatchWorkbenchCommand("open-images")).toBe(true); dispatchWorkbenchCommand("open-folder"); });
    expect(openImages).not.toHaveBeenCalled();
    await act(async () => { finishRestore(snapshot); });
    await waitFor(() => expect(openImages).toHaveBeenCalledExactlyOnceWith("files"));
    await act(async () => { finishOpen(snapshot); });
  });

  it.each(["open-folder", "open-study", "save-study"] as const)("routes native %s through the current workbench", async (command) => {
    const openImages = vi.fn().mockResolvedValue(snapshot);
    const saveAs = vi.fn().mockResolvedValue(snapshot);
    const bridge = api({ openImages, saveAs });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findAllByText("Specimen");
    act(() => { expect(dispatchWorkbenchCommand(command)).toBe(true); });
    await waitFor(() => {
      if (command === "open-folder") expect(openImages).toHaveBeenCalledExactlyOnceWith("folder");
      else if (command === "open-study") expect(bridge.openStudy).toHaveBeenCalledOnce();
      else expect(saveAs).toHaveBeenCalledOnce();
    });
  });

  it.each(["click", "drag", "other-display"] as const)("detaches the current unsaved display state with its source fingerprint by %s", async (gesture) => {
    const open = vi.fn().mockResolvedValue({ views: [] });
    window.lociImageWindows = { open } as unknown as NonNullable<Window["lociImageWindows"]>;
    try {
      render(<ResearchWorkbench api={api()} onBack={vi.fn()} otherDisplayAvailable={gesture === "other-display"} />);
      await openTool("View", "Display");
      const opacity = await screen.findByLabelText("Channel 1 opacity");
      fireEvent.change(opacity, { target: { value: "0.37" } });
      const toolbar = screen.getByRole("group", { name: "Image view" });
      const grip = within(toolbar).getByRole("button", { name: "Detach image" });
      const other = within(toolbar).queryByRole("button", { name: "Show source image on other display" });
      if (gesture !== "other-display") expect(other).toBeNull();
      if (gesture === "other-display") fireEvent.click(other!);
      else if (gesture === "click") fireEvent.click(grip);
      else dropPanelOutside(toolbar);
      await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(snapshot.sources[0].id,
        expect.objectContaining({ sourceSha256: snapshot.sources[0].sha256,
          presentation: expect.objectContaining({ channels: expect.arrayContaining([
            expect.objectContaining({ channel: 0, opacity: 0.37 }),
          ]), mode: "plane", tool: "navigate" }) }),
        ...(gesture === "drag" ? [{ atPointer: true, dropPoint: panelDropPoint }] : gesture === "other-display" ? [gesture] : [])));
    } finally { delete window.lociImageWindows; }
  });

  it("cancels the image toolbar drag if the active source changes before release", async () => {
    const other = { ...snapshot.sources[0], id: "e".repeat(32), sha256: "f".repeat(64), name: "New active source" };
    const open = vi.fn().mockResolvedValue({ views: [] });
    window.lociImageWindows = { open } as unknown as NonNullable<Window["lociImageWindows"]>;
    try {
      render(<ResearchWorkbench api={api({ getSnapshot: async () => ({ ...snapshot, sources: [...snapshot.sources, other] }) })}
        onBack={vi.fn()} />);
      const toolbar = await screen.findByRole("group", { name: "Image view" });
      await waitFor(() => expect(within(toolbar).getByRole("button", { name: "Detach image" })).toBeEnabled());
      const { capture, release } = installPanelPointerCapture(toolbar);
      panelPointer(toolbar, "pointerdown");
      panelPointer(window, "pointermove", { clientX: -20 });
      expect(capture).toHaveBeenCalledExactlyOnceWith(7);
      fireEvent.click(screen.getByLabelText(other.name));
      await screen.findByLabelText(`Image viewer: ${other.name}`);
      panelPointer(window, "pointerup", { clientX: -20 });
      expect(release).toHaveBeenCalledExactlyOnceWith(7);
      expect(open).not.toHaveBeenCalled();
    } finally { delete window.lociImageWindows; }
  });

  it("returns from detached controls to the chosen source rather than the first imported image", async () => {
    const second = { ...snapshot.sources[0], id: "e".repeat(32), sha256: "f".repeat(64), name: "Return target" };
    const desktop = api({ getSnapshot: async () => ({ ...snapshot, sources: [...snapshot.sources, second] }) });
    render(<ResearchWorkbench api={desktop} initialSourceId={second.id} onBack={vi.fn()} />);
    expect(await screen.findByLabelText("Image viewer: Return target")).toBeVisible();
    expect(screen.queryByLabelText("Image viewer: Specimen")).not.toBeInTheDocument();
  });

  it("opens the dedicated epidermal measurement workflow and finds fluorescence by task name", async () => {
    const desktop = api();
    const execute = vi.mocked(desktop.execute);
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Specimen");
    fireEvent.change(screen.getByLabelText("Display scope"), { target: { value: "max" } });
    await waitFor(() => expect(execute).toHaveBeenCalledWith("viewer_tile",
      expect.objectContaining({ projection: "max" }),
      expect.objectContaining({ viewer_lane: expect.stringMatching(/^image-viewport-/) })));
    const before = execute.mock.calls.length;
    await openTool("Annotate", "Epidermis");
    await waitFor(() => {
      const requests = execute.mock.calls.slice(before).filter(([operation]) => operation === "viewer_tile");
      expect(requests.length).toBeGreaterThan(0);
      requests.forEach(([, request]) => {
        expect(request).not.toHaveProperty("projection");
        expect(request.selection ?? request).not.toHaveProperty("z_stop");
      });
    });
    expect(await screen.findByRole("heading", { name: "Epidermal thickness" })).toBeVisible();
    expect(screen.getByLabelText("Transect class")).toBeVisible();
    expect(screen.getByRole("button", { name: "Epidermal Transect" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Rectangle" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    fireEvent.change(screen.getByLabelText("Search all tools"), { target: { value: "fluorescence" } });
    expect(screen.getByRole("option", { name: /Fluorescence & field assay/ })).toBeVisible();
  });

  it("keeps file drag state stable across children and clears it on every exit path", async () => {
    const openDropped = vi.fn().mockResolvedValue(null);
    const openImages = vi.fn().mockResolvedValue(null);
    render(
      <ResearchWorkbench
        api={api({
          getSnapshot: vi.fn().mockResolvedValue(null),
          openDropped,
          openImages,
        })}
        onBack={vi.fn()}
      />,
    );

    const main = await screen.findByRole("main", { name: "Loci workspace" });
    const primary = screen.getByRole("button", { name: "Open images" });
    const file = new File(["image"], "field.tif", { type: "image/tiff" });
    const transfer = { types: ["Files"], files: [file], dropEffect: "none" };
    fireEvent.dragEnter(main, { dataTransfer: transfer });
    expect(main).toHaveClass("is-drag-active");
    expect(screen.getByRole("heading", { name: "Drop to open" })).toBeVisible();

    fireEvent.dragEnter(primary, { dataTransfer: transfer });
    fireEvent.dragLeave(primary, { dataTransfer: transfer });
    expect(main).toHaveClass("is-drag-active");
    fireEvent.dragLeave(main, { dataTransfer: transfer });
    expect(main).not.toHaveClass("is-drag-active");

    fireEvent.dragEnter(main, { dataTransfer: transfer });
    fireEvent.click(primary);
    expect(main).not.toHaveClass("is-drag-active");
    await waitFor(() => expect(openImages).toHaveBeenCalledWith("files"));

    fireEvent.dragEnter(main, { dataTransfer: transfer });
    fireEvent(window, new Event("blur"));
    expect(main).not.toHaveClass("is-drag-active");

    fireEvent.dragEnter(main, { dataTransfer: transfer });
    fireEvent.drop(main, { dataTransfer: transfer });
    expect(main).not.toHaveClass("is-drag-active");
    await waitFor(() => expect(openDropped).toHaveBeenCalledWith([file]));
  });

  it("exposes settings, selection state, inspector state, and visible scalar labels", async () => {
    const onOpenSettings = vi.fn();
    render(
      <ResearchWorkbench
        api={api()}
        onBack={vi.fn()}
        onOpenSettings={onOpenSettings}
      />,
    );

    await screen.findByRole("main", { name: "Research workspace" });
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();

    const sourceButton = screen.getByRole("button", { name: /Specimen/ });
    expect(sourceButton).toHaveAttribute("aria-current", "true");

    const displayTab = screen.getByRole("button", { name: "View" });
    const processTab = screen.getByRole("button", { name: "Analyze" });
    expect(displayTab).toHaveAttribute("aria-pressed", "true");
    expect(processTab).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(processTab);
    expect(displayTab).toHaveAttribute("aria-pressed", "false");
    expect(processTab).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(displayTab);
    fireEvent.click(await screen.findByText("DAPI", { selector: ".source-display summary span" }));

    for (const [name, label] of [
      ["Channel 1 low", "Low"],
      ["Channel 1 high", "High"],
      ["Channel 1 gamma", "Gamma"],
      ["Channel 1 color", "Colour"],
    ]) {
      const control = await screen.findByLabelText(name);
      expect(control).toHaveAccessibleName(name);
      expect(control.closest(".display-level, .source-colour")).toHaveTextContent(label);
    }

    const historyButton = screen.getByRole("button", {
      name: /Segmentation/i,
    });
    expect(historyButton).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(historyButton);
    await waitFor(() =>
      expect(historyButton).toHaveAttribute("aria-pressed", "true"),
    );
  });

  it.each(["empty", "loaded"] as const)("pauses contextual help during %s workspace error recovery and restores it after dismissal", async (state) => {
    const failure = new Error("Study destination is unavailable");
    const desktop = api(state === "empty"
      ? { getSnapshot: vi.fn().mockResolvedValue(null), openStudy: vi.fn().mockRejectedValue(failure) }
      : { saveAs: vi.fn().mockRejectedValue(failure) });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} onOpenSettings={vi.fn()} />);
    await screen.findByRole("main", { name: state === "empty" ? "Loci workspace" : "Research workspace" });
    if (state === "loaded") {
      await waitFor(() => expect(screen.getByLabelText("Image viewer: Specimen")).toHaveAttribute("data-prepared", "true"));
    }
    const settings = screen.getByRole("button", { name: "Open settings" });
    await waitFor(() => expect(settings).toHaveAttribute("data-loci-help", "Appearance and preferences"));
    fireEvent.keyDown(document.body, { key: "Tab" });
    fireEvent.focusIn(settings);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Appearance and preferences");

    fireEvent.click(screen.getByRole("button", { name: state === "empty" ? "Open study" : "Save study" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(failure.message);
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
    expect(settings).not.toHaveAttribute("aria-describedby");
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(document.body, { key: "Tab" });
      fireEvent.focusIn(settings);
      fireEvent.pointerOver(settings);
      act(() => vi.advanceTimersByTime(500));
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: "Tab" });
      fireEvent.focusIn(settings);
      act(() => vi.advanceTimersByTime(0));
      expect(screen.getByRole("tooltip")).toHaveTextContent("Appearance and preferences");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the current plane histogram from Statistics even when object results exist", async () => {
    const study = structuredClone(snapshot);
    study.results[0].source_sha256 = study.sources[0].sha256;
    study.results[0].arrays = { labels: { shape: [48, 64], dtype: "uint32" } };
    const desktop = api({ getSnapshot: async () => study });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Specimen");
    await openTool("Results", "Population");
    expect(await screen.findByRole("group", { name: "Results on this image" })).toBeVisible();
    const histogram = screen.getByRole("button", { name: "Histogram & levels" });
    await waitFor(() => expect(histogram).toBeEnabled());
    fireEvent.click(histogram);
    const disclosure = document.querySelector(".source-channel[open] .source-histogram-disclosure[open]");
    expect(disclosure?.querySelector("summary")).toHaveFocus();
    await waitFor(() => expect(desktop.execute).toHaveBeenCalledWith("viewer_histogram",
      expect.objectContaining({ source_id: study.sources[0].id, z: 1, t: 0 })));
  });

  it.each([1, 2])("offers %i matching measurements in Statistics when no result is selected", async (count) => {
    const study = structuredClone(snapshot);
    const measured: ResearchResult = { ...study.results[0], source_sha256: study.sources[0].sha256,
      arrays: { labels: { shape: [48, 64], dtype: "uint32" } } };
    study.results = [
      measured,
      ...(count === 2 ? [{ ...measured, id: "3".repeat(32), revision_hash: "4".repeat(64) }] : []),
      { ...measured, id: "6".repeat(32), source_sha256: "7".repeat(64) },
      { ...measured, id: "8".repeat(32), kind: "annotation-agreement" },
    ];
    const desktop = api({ getSnapshot: async () => study });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Specimen");
    await openTool("Results", "Population");
    const choices = within(await screen.findByRole("group", { name: "Results on this image" }));
    expect(choices.getAllByRole("button", { name: /Revision [a-f0-9]{8}$/ })).toHaveLength(count);
    const choose = choices.getByRole("button", { name: /Revision dddddddd$/ });
    await waitFor(() => expect(choose).toBeEnabled());
    fireEvent.click(choose);
    await waitFor(() => expect(desktop.execute).toHaveBeenCalledWith("result",
      expect.objectContaining({ result_id: measured.id })));
  });

  it.each(["same", "image", "revision", "source"] as const)("resumes only an exact result after Save As (%s)", async mismatch => {
    const study = structuredClone(snapshot);
    const original = study.results[0];
    original.source_sha256 = study.sources[0].sha256;
    original.arrays = { labels: { shape: [48, 64], dtype: "uint32" } };
    if (mismatch === "image") {
      original.kind = "specialist-maps-2d";
      original.object_count = 0;
      original.arrays = { image: { shape: [48, 64], dtype: "float32" }, raw: { shape: [48, 64], dtype: "uint8" } };
    }
    const copy = structuredClone(study);
    copy.project.project_id = "3".repeat(32);
    copy.results.unshift({ ...copy.results[0], id: "7".repeat(32), revision_hash: "6".repeat(64) });
    if (mismatch === "revision") copy.results[1].revision_hash = "8".repeat(64);
    if (mismatch === "source") {
      copy.sources[0].sha256 = "9".repeat(64);
      for (const item of copy.results) item.source_sha256 = copy.sources[0].sha256;
    }
    const desktop = api({ getSnapshot: async () => study, saveAs: vi.fn(async () => copy) });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Specimen");
    const layer = () => document.querySelector(`button[data-result-id="${original.id}"]`)!;
    fireEvent.click(layer());
    await waitFor(() => expect(layer()).toHaveAttribute("aria-pressed", "true"));
    const save = screen.getByRole("button", { name: "Save study" });
    await waitFor(() => expect(save).toBeEnabled());
    vi.mocked(desktop.execute).mockClear();
    fireEvent.click(save);
    await waitFor(() => expect(document.querySelector(`[data-result-id="${copy.results[0].id}"]`)).toBeInTheDocument());
    const expected = expect.objectContaining({ result_id: original.id });
    if (mismatch === "same" || mismatch === "image") {
      await waitFor(() => expect(desktop.execute).toHaveBeenCalledWith("result", expected));
      expect(layer()).toHaveAttribute("aria-pressed", "true");
    } else {
      await waitFor(() => expect(layer()).toHaveAttribute("aria-pressed", "false"));
      expect(desktop.execute).not.toHaveBeenCalledWith("result", expected);
    }
    expect(desktop.execute).not.toHaveBeenCalledWith("result", expect.objectContaining({ result_id: copy.results[0].id }));
  });

  it("shows the blocking local job before opening a Save as dialog and allows a copy once settled", async () => {
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const reveal = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: reveal });
    onTestFinished(() => {
      if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    });
    const active = structuredClone(snapshot);
    active.jobs = [{
      id: "9".repeat(32), operation: "run_recipe", request: { source_id: active.sources[0].id },
      request_key: `loci-batch:${"8".repeat(32)}:initial:00000`, request_hash: "3".repeat(64), state: "queued",
      created_at: "2026-09-02T00:00:00Z", updated_at: "2026-09-02T00:01:00Z", progress: 0,
      cancel_requested: false, result_ids: [], error: null,
    }];
    const saveAs = vi.fn().mockResolvedValue(null);
    const cancelJob = vi.fn(async () => {
      active.jobs = [{ ...active.jobs[0], state: "cancelled", updated_at: "2026-09-02T00:02:00Z" }];
    });
    const bridge = api({ getSnapshot: async () => active, saveAs, cancelJob });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const save = await screen.findByRole("button", { name: "Save study" });
    fireEvent.click(save);
    const jobs = await screen.findByRole("region", { name: "Job center" });
    expect(within(jobs).getByText(/before saving a copy/i)).toBeVisible();
    expect(jobs.querySelector('[data-job-id="' + active.jobs[0].id + '"]')).toHaveFocus();
    expect(reveal).toHaveBeenCalledWith({ block: "nearest" });
    expect(saveAs).not.toHaveBeenCalled();
    expect(cancelJob).not.toHaveBeenCalled();
    fireEvent.click(within(jobs).getByRole("button", { name: "Cancel" }));
    await within(jobs).findByText("Cancelled", {}, { timeout: 2500 });
    expect(within(jobs).queryByText(/before saving a copy/i)).toBeNull();
    fireEvent.click(within(jobs).getByRole("button", { name: "Close Job Center" }));
    fireEvent.click(save);
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));
  });

  it("locks the visible workspace while Save as study settles and always releases it", async () => {
    let settle!: {
      resolve: (value: ResearchSnapshot | null) => void;
      reject: (reason: Error) => void;
    };
    const saveAs = vi.fn(() => new Promise<ResearchSnapshot | null>((resolve, reject) => {
      settle = { resolve, reject };
    }));
    render(<ResearchWorkbench api={api({ saveAs })} onBack={vi.fn()} />);
    const main = await screen.findByRole("main", { name: "Research workspace" });
    const viewer = await screen.findByLabelText("Image viewer: Specimen");

    const beginSave = async () => {
      const priorCalls = saveAs.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "Save study" }));
      await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(priorCalls + 1));
      expect(main).toHaveAttribute("inert");
      expect(main).toHaveAttribute("aria-busy", "true");
      expect(screen.getByText("Updating workspace…")).toBeVisible();
      expect(viewer).toBeInTheDocument();
      expect(screen.getByLabelText("Active image")).toHaveTextContent("Specimen");
    };

    await beginSave();
    settle.resolve(null);
    await waitFor(() => expect(main).not.toHaveAttribute("inert"));
    expect(main).not.toHaveAttribute("aria-busy");
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Specimen");

    await beginSave();
    settle.reject(new Error("Save destination is unavailable"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Save destination is unavailable");
    await waitFor(() => expect(main).not.toHaveAttribute("inert"));
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Specimen");
    expect(screen.getByRole("button", { name: /Specimen/ })).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await beginSave();
    settle.resolve({ ...snapshot, project: { title: "Saved study" } });
    await waitFor(() => expect(main).not.toHaveAttribute("inert"));
    expect(main).not.toHaveAttribute("aria-busy");
    expect(screen.queryByText("Updating workspace…")).not.toBeInTheDocument();
  });

  it("pauses pending source refinement through a cancelled Save as without losing the last frame", async () => {
    let finishSave!: (value: null) => void;
    let rejectTile!: (error: Error) => void;
    let delayed = false;
    const saveAs = vi.fn(() => new Promise<null>((resolve) => { finishSave = resolve; }));
    const desktop = api({ saveAs });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_tile" && !request.overview && !delayed) {
        delayed = true;
        return new Promise((_, reject) => { rejectTile = reject; });
      }
      return original(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(delayed).toBe(true));
    const previousCacheBytes = Number(viewer.getAttribute("data-cache-bytes"));
    expect(previousCacheBytes).toBeGreaterThan(0);
    const previousCamera = viewer.getAttribute("data-camera");
    fireEvent.click(screen.getByText("File"));
    fireEvent.click(screen.getByRole("button", { name: "Save as study…" }));
    await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
    rejectTile(new Error("Wait for the study to finish opening."));
    await waitFor(() => expect(viewer.querySelector(".image-view-loading")).toBeNull());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(viewer).toHaveAttribute("data-cache-bytes", String(previousCacheBytes));
    expect(viewer).toHaveAttribute("data-camera", previousCamera);
    finishSave(null);
    await waitFor(() => expect(Number(viewer.getAttribute("data-cache-bytes"))).toBeGreaterThan(previousCacheBytes));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(viewer).toHaveAttribute("data-camera", previousCamera);
  });

  it("drains display writes and pauses refinement for the OrganoidTracker graph import", async () => {
    const active = structuredClone(snapshot);
    active.results = [];
    const source = active.sources[0];
    source.source_kind = "native";
    source.metadata.dimensions!.t = 2;
    source.metadata.levels![0].dimensions.t = 2;
    source.metadata.physical_calibration = { unit: "µm", spacing: [2, 0.5, 0.25] };
    source.metadata.timing = { source: "ome-time-increment", uniform_interval: 30, interval_unit: "s" };
    const graph: OrganoidGraph = {
      id: "c".repeat(32), graph_sha256: "c".repeat(64), file_sha256: "d".repeat(64),
      source_id: source.id, source_sha256: source.sha256, first: 0, origin: "model-output",
      spacing_xyz_um: [0.25, 0.5, 2], interval_s: 30,
      nodes: [[0, 4, 3, 1], [1, 5, 4, 2]], edges: [[0, 1, 0.72, 0.9]],
    };
    let finishImport!: (graph: OrganoidGraph) => void;
    let finishViewWrite!: () => void;
    let rejectRefinement!: (error: Error) => void;
    let importPending = false;
    const duringImport: string[] = [];
    const importOrganoidGraph = vi.fn(() => new Promise<OrganoidGraph>(resolve => {
      importPending = true;
      finishImport = value => { importPending = false; resolve(value); };
    }));
    const desktop = api({ getSnapshot: vi.fn().mockResolvedValue(active), importOrganoidGraph });
    const execute = desktop.execute;
    desktop.execute = vi.fn(async (operation, request, options) => {
      if (importPending) {
        duringImport.push(operation);
        throw new Error("Wait for the study to finish opening.");
      }
      if (operation === "viewer_tile" && !request.overview && !rejectRefinement) {
        return new Promise((_, reject) => { rejectRefinement = reject; });
      }
      if (operation === "save_source_view" && !finishViewWrite) {
        return new Promise(resolve => { finishViewWrite = () => resolve(execute(operation, request, options)); });
      }
      return execute(operation, request, options);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    const main = await screen.findByRole("main", { name: "Research workspace" });
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(rejectRefinement).toBeTypeOf("function"));
    await openTool("Analyze", "Temporal");
    const panel = within(screen.getByRole("region", { name: "OrganoidTracker lineage" }));
    fireEvent.change(panel.getByLabelText(/time point at the first image frame/), { target: { value: "0" } });
    fireEvent.change(panel.getByLabelText("Graph origin"), { target: { value: "model-output" } });
    fireEvent.click(panel.getByRole("button", { name: "Choose .aut graph…" }));
    expect(main).toHaveAttribute("inert");
    expect(importOrganoidGraph).not.toHaveBeenCalled();
    await waitFor(() => expect(finishViewWrite).toBeTypeOf("function"));
    await act(async () => { finishViewWrite(); });
    expect(importOrganoidGraph).toHaveBeenCalledExactlyOnceWith({ id: source.id, sha256: source.sha256 }, 0, "model-output");
    await act(async () => { rejectRefinement(new Error("Wait for the study to finish opening.")); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(duringImport).toEqual([]);
    await act(async () => { finishImport(graph); });
    expect(main).not.toHaveAttribute("inert");
    expect(panel.getByText("2 positions, 1 links, 0 branch parents")).toBeVisible();
    expect(panel.getByRole("button", { name: "View later source plane" })).toBeEnabled();
    expect(screen.getByLabelText("Image viewer: Specimen")).toBe(viewer);
  });

  it.each(["success", "cancel", "error"] as const)(
    "drains saved display settings and pauses refinement for result export (%s)",
    async (outcome) => {
      const reviewed = structuredClone(snapshot);
      reviewed.results[0].review = { disposition: "reviewed" };
      reviewed.sources[0].metadata.dimensions!.z = 1;
      reviewed.sources[0].metadata.levels![0].dimensions.z = 1;
      reviewed.sources[0].source_kind = "native";
      const planeGeometry = { axes: "YX", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], unit: "pixel", frame: "image" };
      reviewed.results[0].source_sha256 = reviewed.sources[0].sha256;
      reviewed.results[0].selection = { x: 0, y: 0, width: 64, height: 48, z: 0, t: 0, c: 0, level: 0 };
      reviewed.results[0].geometry = planeGeometry;
      reviewed.results[0].arrays = { image: { shape: [48, 64], dtype: "float64" } };
      let main!: HTMLElement;
      let finishWrite!: () => void;
      let finishExport!: (value: unknown) => void;
      let rejectExport!: (error: Error) => void;
      let rejectTile!: (error: Error) => void;
      let blockWrite = false;
      let blockRefinement = false;
      let pendingWrite: Record<string, unknown> | null = null;
      let pendingTile = false;
      const exportResult = vi.fn(() => {
        expect(main).toHaveAttribute("inert");
        return new Promise((resolve, reject) => { finishExport = resolve; rejectExport = reject; });
      });
      const desktop = api({ getSnapshot: vi.fn().mockResolvedValue(reviewed), exportResult });
      const original = desktop.execute;
      desktop.execute = vi.fn(async (operation, request, options) => {
        if (operation === "result_view") return {
          ...resultView(reviewed.results[0], "z", 0, [48, 64]),
          geometry: planeGeometry,
        };
        const state = request.state as { channels?: Array<{ low?: number }> } | undefined;
        if (operation === "save_source_view" && blockWrite && state?.channels?.[0]?.low === 7) {
          blockWrite = false;
          pendingWrite = structuredClone(request);
          return new Promise((resolve) => {
            finishWrite = () => resolve({ source_id: request.source_id,
              source_sha256: request.source_sha256, revision: Number(request.expected_revision) + 1,
              state: request.state });
          });
        }
        if (operation === "viewer_tile" && !request.overview && blockRefinement) {
          blockRefinement = false;
          pendingTile = true;
          return new Promise((_, reject) => { rejectTile = reject; });
        }
        return original(operation, request, options);
      });
      render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
      main = await screen.findByRole("main", { name: "Research workspace" });
      await selectHistoryResult();
      await openTool("View", "Display");
      const low = await screen.findByLabelText("Channel 1 low");
      await waitFor(() => expect(low).toHaveValue("0"));
      blockWrite = true;
      blockRefinement = true;
      fireEvent.change(low, { target: { value: "7" } });
      fireEvent.keyDown(low, { key: "Enter" });
      await waitFor(() => expect(pendingTile).toBe(true));
      await waitFor(() => expect(pendingWrite).not.toBeNull());
      const viewer = screen.getByLabelText("Image viewer: Specimen");
      const camera = viewer.getAttribute("data-camera");
      const cacheBytes = Number(viewer.getAttribute("data-cache-bytes"));
      expect(cacheBytes).toBeGreaterThan(0);
      expect(pendingWrite).toEqual(expect.objectContaining({
        source_id: reviewed.sources[0].id, source_sha256: reviewed.sources[0].sha256,
        state: expect.objectContaining({ channels: expect.arrayContaining([
          expect.objectContaining({ channel: 0, low: 7, high: 255 }),
        ]) }),
      }));
      await openTool("Results", "Info");
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
      fireEvent.click(screen.getByRole("button", { name: "Export result" }));
      expect(main).toHaveAttribute("inert");
      expect(exportResult).not.toHaveBeenCalled();
      await act(async () => { finishWrite(); });
      await waitFor(() => expect(exportResult).toHaveBeenCalledExactlyOnceWith(
        reviewed.results[0].id, reviewed.results[0].revision_hash, undefined,
      ));
      await act(async () => { rejectTile(new Error("Wait for the study to finish opening.")); });
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(viewer).toHaveAttribute("data-camera", camera);
      expect(Number(viewer.getAttribute("data-cache-bytes"))).toBeGreaterThanOrEqual(cacheBytes);
      await act(async () => {
        if (outcome === "error") rejectExport(new Error("Export destination unavailable"));
        else finishExport(outcome === "cancel" ? null : { exported: true });
      });
      await waitFor(() => expect(main).not.toHaveAttribute("inert"));
      if (outcome === "error") {
        expect(screen.getByRole("alert")).toHaveTextContent("Export destination unavailable");
        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      } else expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      await openTool("View", "Display");
      expect(screen.getByLabelText("Channel 1 low")).toHaveValue("7");
      expect(screen.getByLabelText("Channel 1 high")).toHaveValue("255");
      expect(screen.getByLabelText("Image viewer: Specimen")).toBe(viewer);
      expect(viewer).toHaveAttribute("data-camera", camera);
      await waitFor(() => expect(Number(viewer.getAttribute("data-cache-bytes"))).toBeGreaterThan(cacheBytes));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(desktop.execute).not.toHaveBeenCalledWith("run_recipe", expect.anything());
    },
  );

  it.each(["success", "cancel", "error"] as const)(
    "coordinates the label picker with pending display saves and refinement (%s)",
    async (outcome) => {
      const active = structuredClone(snapshot);
      active.sources[0].source_kind = "native";
      active.results = [];
      let finishWrite!: () => void;
      let finishPicker!: (value: ResearchLabelsImportPreview | null) => void;
      let rejectPicker!: (error: Error) => void;
      let rejectTile!: (error: Error) => void;
      let blockWrite = false;
      let blockRefinement = false;
      let pendingTile = false;
      let pickerPending = false;
      let main!: HTMLElement;
      const labelsImportPreview = vi.fn((_request: Parameters<NonNullable<ResearchDesktopApi["labelsImportPreview"]>>[0]) => {
        expect(main).toHaveAttribute("inert");
        pickerPending = true;
        return new Promise<ResearchLabelsImportPreview | null>((resolve, reject) => {
          finishPicker = (value) => { pickerPending = false; resolve(value); };
          rejectPicker = (error) => { pickerPending = false; reject(error); };
        });
      });
      const desktop = api({ getSnapshot: vi.fn().mockResolvedValue(active), labelsImportPreview });
      const original = desktop.execute;
      const duringPicker: string[] = [];
      const savedViews: Array<Record<string, unknown>> = [];
      desktop.execute = vi.fn(async (operation, request, options) => {
        if (pickerPending) {
          duringPicker.push(operation);
          throw new Error("Wait for the study to finish opening.");
        }
        const state = request.state as { channels?: Array<{ low?: number }> } | undefined;
        if (operation === "save_source_view" && blockWrite && state?.channels?.[0]?.low === 7) {
          blockWrite = false;
          return new Promise((resolve) => { finishWrite = () => {
            savedViews.push(structuredClone(request));
            resolve({ source_id: request.source_id,
              source_sha256: request.source_sha256, revision: Number(request.expected_revision) + 1, state: request.state });
          }; });
        }
        if (operation === "viewer_tile" && !request.overview && blockRefinement) {
          blockRefinement = false;
          pendingTile = true;
          return new Promise((_, reject) => { rejectTile = reject; });
        }
        const output = await original(operation, request, options);
        if (operation === "save_source_view") savedViews.push(structuredClone(request));
        return output;
      });
      // Install the clock before the viewer schedules any display saves or frames.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
      onTestFinished(() => { vi.useRealTimers(); });
      await act(async () => { render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />); });
      main = screen.getByRole("main", { name: "Research workspace" });
      const taskGroups = within(screen.getByRole("navigation", { name: "Task groups" }));
      const low = screen.getByLabelText("Channel 1 low");
      expect(low).toHaveValue("0");
      blockWrite = true;
      blockRefinement = true;
      fireEvent.change(low, { target: { value: "7" } });
      fireEvent.keyDown(low, { key: "Enter" });
      await act(async () => { vi.advanceTimersToNextFrame(); });
      expect(pendingTile).toBe(true);
      // The picker must drain the queued display write before acquiring the main-process lock.
      expect(finishWrite).toBeUndefined();
      fireEvent.click(taskGroups.getByRole("button", { name: "Analyze" }));
      fireEvent.click(screen.getByText("Import existing labels", { selector: "summary" }));
      const viewer = screen.getByLabelText("Image viewer: Specimen");
      const camera = viewer.getAttribute("data-camera");
      const cacheBytes = Number(viewer.getAttribute("data-cache-bytes"));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Import labels" }));
        expect(main).toHaveAttribute("inert");
        expect(labelsImportPreview).not.toHaveBeenCalled();
      });
      expect(finishWrite).toBeTypeOf("function");
      expect(labelsImportPreview).not.toHaveBeenCalled();
      await act(async () => { finishWrite(); });
      expect(labelsImportPreview).toHaveBeenCalledOnce();
      const request = labelsImportPreview.mock.calls[0][0];
      expect(request).toEqual(expect.objectContaining({ source_id: active.sources[0].id,
        source_sha256: active.sources[0].sha256,
        selection: { x: 0, y: 0, width: 64, height: 48, t: 0, c: 0, z: 1, level: 0 } }));
      await act(async () => { rejectTile(new Error("Wait for the study to finish opening.")); });
      // Cross the 400 ms autosave deadline while the native picker is open.
      await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(viewer).toHaveAttribute("data-camera", camera);
      expect(Number(viewer.getAttribute("data-cache-bytes"))).toBeGreaterThanOrEqual(cacheBytes);
      expect(duringPicker).toEqual([]);
      await act(async () => {
        if (outcome === "error") rejectPicker(new Error("Unsupported label dtype"));
        else finishPicker(outcome === "cancel" ? null : labelsPreview(request));
      });
      expect(main).not.toHaveAttribute("inert");
      if (outcome === "success") {
        expect(screen.getByAltText("Checked label overlay on the selected source plane")).toBeVisible();
        expect(screen.getByRole("button", { name: "Import on this plane" })).toBeEnabled();
      } else {
        expect(screen.queryByRole("button", { name: "Import on this plane" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Import labels" })).toBeEnabled();
        if (outcome === "error") expect(screen.getByRole("alert")).toHaveTextContent("Unsupported label dtype");
        else expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      }
      fireEvent.click(taskGroups.getByRole("button", { name: "View" }));
      const restoredLow = screen.getByLabelText("Channel 1 low");
      expect(restoredLow).toHaveValue("7");
      expect(screen.getByLabelText("Image viewer: Specimen")).toBe(viewer);
      expect(viewer).toHaveAttribute("data-camera", camera);
      fireEvent.change(restoredLow, { target: { value: "8" } });
      fireEvent.keyDown(restoredLow, { key: "Enter" });
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(desktop.execute).toHaveBeenCalledWith("save_source_view", expect.objectContaining({
        source_id: active.sources[0].id, source_sha256: active.sources[0].sha256,
        state: expect.objectContaining({ channels: expect.arrayContaining([expect.objectContaining({ low: 8 })]) }),
      }));
      expect(savedViews.at(-1)).toEqual(expect.objectContaining({
        expected_revision: Number(savedViews.find((request) =>
          (request.state as { channels: Array<{ low: number }> }).channels[0].low === 7)!.expected_revision) + 1,
        state: expect.objectContaining({ channels: expect.arrayContaining([expect.objectContaining({ low: 8 })]) }),
      }));
      expect(duringPicker).toEqual([]);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each(["cancel grant", "cancel image export", "save conflict"])("drains the current view before assistant handoff (%s)", async outcome => {
    const active = structuredClone(snapshot);
    active.results = [];
    let closePicker!: () => void;
    let conflict = false;
    const image = outcome === "cancel image export";
    const pick = vi.fn(() => new Promise<null>(resolve => {
      closePicker = () => resolve(null);
    }));
    const desktop = api({ getSnapshot: vi.fn().mockResolvedValue(active),
      ...(image ? { exportVisionHandoff: pick } : { createAgentAccess: pick }) });
    const original = desktop.execute;
    const writes: Record<string, unknown>[] = [];
    desktop.execute = vi.fn(async (operation, request, options) => {
      if (operation === "validate_recipe") return {
        source_id: request.source_id, selection: request.selection, recipe_sha256: "c".repeat(64),
        estimated_working_bytes: 1024, resolved_device: "cpu", scientific_validation: "unvalidated-research-method",
      };
      if (operation === "save_source_view") {
        writes.push(structuredClone(request));
        if (conflict) throw new Error("Display revision changed");
      }
      return original(operation, request, options);
    });
    await act(async () => { render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />); });
    await openAdvancedTool("Connect an assistant");
    if (image) fireEvent.change(screen.getByLabelText("Assistant client"), { target: { value: "web" } });
    const handoff = screen.getByRole("button", { name: image ? "Export vision handoff" : /Grant selected access/ });
    await waitFor(() => expect(handoff).toBeEnabled());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const viewer = screen.getByLabelText("Image viewer: Specimen");
    const zoom = within(viewer).getByRole("button", { name: "Zoom in" });
    const count = writes.length;
    conflict = outcome === "save conflict";
    fireEvent.click(zoom);
    const camera = JSON.parse(viewer.getAttribute("data-camera")!);
    expect(writes).toHaveLength(count);
    await act(async () => { fireEvent.click(handoff); });
    expect(writes).toHaveLength(count + 1);
    expect(writes.at(-1)?.state).toMatchObject({ camera });
    if (outcome === "save conflict") {
      expect(pick).not.toHaveBeenCalled();
      expect(screen.getAllByText(/Display revision changed/).length).toBeGreaterThan(0);
      return;
    }
    expect(pick).toHaveBeenCalledOnce();
    const revision = Number(writes.at(-1)?.expected_revision);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(writes).toHaveLength(count + 1);
    await act(async () => { closePicker(); });
    expect(viewer).toHaveAttribute("data-camera", JSON.stringify(camera));
    fireEvent.click(zoom);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(writes).toHaveLength(count + 2);
    expect(writes.at(-1)).toMatchObject({
      expected_revision: revision + 1, state: { camera: JSON.parse(viewer.getAttribute("data-camera")!) },
    });
  });

  it("waits for source display preparation before opening the label picker", async () => {
    const active = structuredClone(snapshot);
    active.sources[0].source_kind = "native";
    active.results = [];
    let releaseDefaults!: () => void;
    const pendingDefaults = new Promise<void>((resolve) => { releaseDefaults = resolve; });
    const labelsImportPreview = vi.fn(async (request: Parameters<NonNullable<ResearchDesktopApi["labelsImportPreview"]>>[0]) => labelsPreview(request));
    const desktop = api({ getSnapshot: vi.fn().mockResolvedValue(active), labelsImportPreview });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_defaults") {
        await pendingDefaults;
        return viewerContractResponse(operation, request, active);
      }
      return original(operation, request, options);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    fireEvent.click(screen.getByText("Import existing labels", { selector: "summary" }));
    const choose = screen.getByRole("button", { name: "Import labels" });
    await waitFor(() => expect(desktop.execute).toHaveBeenCalledWith(
      "viewer_defaults", expect.objectContaining({ source_id: active.sources[0].id }),
    ));
    expect(choose).toBeDisabled();
    fireEvent.click(choose);
    expect(labelsImportPreview).not.toHaveBeenCalled();
    await act(async () => releaseDefaults());
    await waitFor(() => expect(choose).toBeEnabled());
    fireEvent.click(choose);
    expect(await screen.findByAltText("Checked label overlay on the selected source plane")).toBeVisible();
    expect(screen.getByRole("button", { name: "Import on this plane" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rejects a label preview after source navigation supersedes its captured intent", async () => {
    const active = structuredClone(snapshot);
    active.sources[0].source_kind = "native";
    active.sources.push({ ...structuredClone(active.sources[0]), id: "f".repeat(32), sha256: "3".repeat(64), name: "Second" });
    active.results = [];
    let finishPicker!: (value: ResearchLabelsImportPreview) => void;
    const labelsImportPreview = vi.fn((_request: Parameters<NonNullable<ResearchDesktopApi["labelsImportPreview"]>>[0]) =>
      new Promise<ResearchLabelsImportPreview>((resolve) => { finishPicker = resolve; }));
    const desktop = api({ getSnapshot: vi.fn().mockResolvedValue(active), labelsImportPreview });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    fireEvent.click(screen.getByText("Import existing labels", { selector: "summary" }));
    const choose = screen.getByRole("button", { name: "Import labels" });
    await waitFor(() => expect(choose).toBeEnabled());
    fireEvent.click(choose);
    await waitFor(() => expect(labelsImportPreview).toHaveBeenCalledOnce());
    // A programmatic source-selection event can supersede the intent even
    // while the native picker keeps ordinary pointer interaction inert.
    fireEvent.click(screen.getByRole("button", { name: /Second/ }));
    await act(async () => { finishPicker(labelsPreview(labelsImportPreview.mock.calls[0][0])); });
    await waitFor(() => expect(screen.getByLabelText("Active image")).toHaveTextContent("Second"));
    expect(screen.queryByAltText("Checked label overlay on the selected source plane")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import on this plane" })).not.toBeInTheDocument();
    expect(desktop.execute).not.toHaveBeenCalledWith("labels_import", expect.anything());
  });

  it("flushes a loaded pending view before closing, restores its exact revision on undo, and saves the study", async () => {
    const first = snapshot.sources[0];
    const second = { ...structuredClone(first), id: "f".repeat(32), sha256: "e".repeat(64), name: "Second" };
    let study: ResearchSnapshot = { ...structuredClone(snapshot), sources: [first, second], results: [],
      workspace: { revision: 0, closed_sources: [], hidden_results: [] } };
    const views = new Map<string, { source_id: string; source_sha256: string; revision: number; state: unknown }>(
      study.sources.map(source => [source.id, { source_id: source.id, source_sha256: source.sha256, revision: 0, state: null }]));
    let gate = false;
    let finishWrite: (() => void) | undefined;
    const events: string[] = [];
    const updateWorkspace = vi.fn(async (change) => {
      events.push("workspace");
      const closing = change.sources[0].visible === false;
      study = { ...study, sources: closing ? [second] : [first, second],
        workspace: { revision: change.expected_revision + 1, closed_sources: closing ? [first] : [], hidden_results: [] } };
      return study;
    });
    const saveAs = vi.fn(async () => { events.push("saveAs"); return study; });
    const desktop = api({ getSnapshot: vi.fn(async () => study), updateWorkspace, saveAs });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request) => {
      const id = String(request.source_id);
      if (operation === "source_view") { events.push(`read:${id}`); return structuredClone(views.get(id)); }
      if (operation === "save_source_view") {
        const prior = views.get(id)!;
        expect(request.source_sha256).toBe(prior.source_sha256);
        if (request.expected_revision !== prior.revision) throw new Error("Display revision conflict");
        if (gate) { gate = false; await new Promise<void>(resolve => { finishWrite = resolve; }); }
        const saved = { ...prior, revision: prior.revision + 1, state: structuredClone(request.state) };
        views.set(id, saved); events.push(`write:${id}:${saved.revision}`); return saved;
      }
      return original(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await openTool("View", "Display");
    const low = await screen.findByLabelText("Channel 1 low");
    await waitFor(() => expect(low).toHaveValue("0"));
    fireEvent.change(low, { target: { value: "7" } }); fireEvent.keyDown(low, { key: "Enter" });
    gate = true;
    fireEvent.click(screen.getByRole("button", { name: "Remove selected images" }));
    try {
      await waitFor(() => expect(finishWrite).toBeDefined());
      expect(updateWorkspace).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Active image")).toHaveTextContent(first.name);
    } finally { finishWrite?.(); }
    await waitFor(() => expect(updateWorkspace).toHaveBeenCalledOnce());
    expect(events.indexOf(`write:${first.id}:1`)).toBeLessThan(events.indexOf("workspace"));
    expect(await screen.findByLabelText("Image viewer: Second")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(updateWorkspace).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByLabelText("Channel 1 low")).toHaveValue("7"));
    expect(screen.getByLabelText("Image viewer: Specimen")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Save study" }));
    await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(updateWorkspace.mock.calls.map(([change]) => change.sources)).toEqual([
      [{ id: first.id, sha256: first.sha256, visible: false }], [{ id: first.id, sha256: first.sha256, visible: true }],
    ]);
  });

  it("retains the active source and revisioned display store when closing fails", async () => {
    const first = snapshot.sources[0];
    const second = { ...structuredClone(first), id: "f".repeat(32), name: "Second" };
    const study = { ...structuredClone(snapshot), sources: [first, second] };
    let revision = 0;
    const updateWorkspace = vi.fn(async () => { throw new Error("Workspace write refused"); });
    const saveAs = vi.fn(async () => null);
    const desktop = api({ getSnapshot: vi.fn(async () => study), updateWorkspace, saveAs });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request) => {
      if (operation === "source_view") return { source_id: first.id, source_sha256: first.sha256, revision, state: null };
      if (operation === "save_source_view") {
        expect(request.source_id).toBe(first.id); expect(request.source_sha256).toBe(first.sha256);
        expect(request.expected_revision).toBe(revision);
        return { source_id: first.id, source_sha256: first.sha256, revision: ++revision, state: request.state };
      }
      return original(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await openTool("View", "Display");
    const low = await screen.findByLabelText("Channel 1 low");
    await waitFor(() => expect(low).toHaveValue("0"));
    // A new source persists its initial view after the camera settles.
    await waitFor(() => expect(desktop.execute).toHaveBeenCalledWith("save_source_view", expect.objectContaining({
      source_id: first.id, expected_revision: 0,
      state: expect.objectContaining({ channels: expect.arrayContaining([expect.objectContaining({ low: 0 })]) }),
    })));
    const initialRevision = revision;
    fireEvent.change(low, { target: { value: "7" } });
    await act(async () => fireEvent.keyDown(low, { key: "Enter" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove selected images" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Workspace write refused");
    expect(screen.getByLabelText("Active image")).toHaveTextContent(first.name);
    expect(screen.getByLabelText("Channel 1 low")).toHaveValue("7");
    expect(desktop.execute).toHaveBeenCalledWith("save_source_view", expect.objectContaining({
      source_id: first.id, expected_revision: initialRevision,
      state: expect.objectContaining({ channels: expect.arrayContaining([expect.objectContaining({ low: 7 })]) }),
    }));
    const revisionAfterCloseFailure = revision;
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    fireEvent.change(low, { target: { value: "9" } });
    await act(async () => fireEvent.keyDown(low, { key: "Enter" }));
    fireEvent.click(screen.getByRole("button", { name: "Save study" }));
    await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
    expect(desktop.execute).toHaveBeenCalledWith("save_source_view", expect.objectContaining({ source_id: first.id,
      expected_revision: revisionAfterCloseFailure, state: expect.objectContaining({ channels: expect.arrayContaining([expect.objectContaining({ low: 9 })]) }) }));
    expect(vi.mocked(desktop.execute).mock.calls.filter(([operation]) => operation === "source_view")).toHaveLength(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["Restore image windows", "Detach image"])("keeps the current image when a display write fails before %s", async name => {
    const handoff = vi.fn();
    window.lociImageWindows = { open: handoff, restore: handoff } as unknown as Window["lociImageWindows"];
    try {
      const desktop = api();
      const original = desktop.execute;
      desktop.execute = vi.fn(async (operation, request) => {
        if (operation === "save_source_view") throw new Error("Synthetic display write failed");
        return original(operation, request);
      });
      render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
      const opacity = await screen.findByLabelText("Channel 1 opacity");
      await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
      fireEvent.change(opacity, { target: { value: "0.37" } });
      fireEvent.click(screen.getByRole("button", { name }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Synthetic display write failed");
      expect(handoff).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Active image")).toHaveTextContent("Specimen");
    } finally { delete window.lociImageWindows; }
  });

  it("keeps a failed pending display write visible and blocks close and Save As", async () => {
    const updateWorkspace = vi.fn(async () => snapshot), saveAs = vi.fn(async () => snapshot);
    const desktop = api({ updateWorkspace, saveAs });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request) => {
      if (operation === "save_source_view") throw new Error("Synthetic display write failed");
      return original(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await openTool("View", "Display");
    const low = await screen.findByLabelText("Channel 1 low");
    await waitFor(() => expect(low).toHaveValue("0"));
    fireEvent.change(low, { target: { value: "7" } }); fireEvent.keyDown(low, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Remove selected images" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Synthetic display write failed");
    expect(updateWorkspace).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Specimen");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    fireEvent.click(screen.getByRole("button", { name: "Save study" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Synthetic display write failed");
    expect(saveAs).not.toHaveBeenCalled();
  });

  it("closes during pending display preparation and ignores the abandoned read after undo", async () => {
    const first = snapshot.sources[0];
    const second = { ...structuredClone(first), id: "f".repeat(32), name: "Second" };
    let study: ResearchSnapshot = { ...structuredClone(snapshot), sources: [first, second], results: [],
      workspace: { revision: 0, closed_sources: [], hidden_results: [] } };
    let rejectDefaults!: (error: Error) => void;
    let delayed = false;
    const updateWorkspace = vi.fn(async (change) => {
      const closing = change.sources[0].visible === false;
      study = { ...study, sources: closing ? [second] : [first, second],
        workspace: { revision: change.expected_revision + 1, closed_sources: closing ? [first] : [], hidden_results: [] } };
      return study;
    });
    const saveAs = vi.fn(async () => study);
    const desktop = api({ getSnapshot: vi.fn(async () => study), updateWorkspace, saveAs });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_defaults" && !delayed) {
        delayed = true; return new Promise((_, reject) => { rejectDefaults = reject; });
      }
      return original(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await waitFor(() => expect(delayed).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Remove selected images" }));
    await screen.findByLabelText("Image viewer: Second");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByLabelText("Image viewer: Specimen");
    await act(async () => { rejectDefaults(new Error("Abandoned display read")); });
    fireEvent.click(screen.getByRole("button", { name: "Save study" }));
    await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(updateWorkspace).toHaveBeenCalledTimes(2);
  });

  it("pauses source refinement across workspace result changes and preserves exact undo", async () => {
    let finishClear!: () => void;
    let rejectTile!: (error: Error) => void;
    let delayed = false;
    const cleared: ResearchSnapshot = {
      ...snapshot,
      results: [],
      workspace: {
        revision: 1,
        closed_sources: [],
        hidden_results: snapshot.results,
      },
    };
    const restored: ResearchSnapshot = {
      ...snapshot,
      workspace: { revision: 2, closed_sources: [], hidden_results: [] },
    };
    const updateWorkspace = vi.fn((request) => {
      if (request.expected_revision === 0) {
        return new Promise<ResearchSnapshot>((resolve) => {
          finishClear = () => resolve(cleared);
        });
      }
      return Promise.resolve(restored);
    });
    const desktop = api({ updateWorkspace });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_tile" && !request.overview && !delayed) {
        delayed = true;
        return new Promise((_, reject) => { rejectTile = reject; });
      }
      return original(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    const main = await screen.findByRole("main", { name: "Research workspace" });
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(delayed).toBe(true));
    const previousCacheBytes = viewer.getAttribute("data-cache-bytes");
    const previousCamera = viewer.getAttribute("data-camera");

    fireEvent.click(screen.getByText("Manage images & results"));
    fireEvent.click(screen.getByRole("button", { name: "Clear image results" }));
    await waitFor(() => expect(updateWorkspace).toHaveBeenCalledOnce());
    expect(main).toHaveAttribute("inert");
    rejectTile(new Error("Wait for the study to finish opening."));
    await Promise.resolve();
    finishClear();

    expect(await screen.findByText("Results cleared from list.")).toBeVisible();
    await waitFor(() => expect(main).not.toHaveAttribute("inert"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Image viewer: Specimen")).toBe(viewer);
    expect(Number(viewer.getAttribute("data-cache-bytes"))).toBeGreaterThanOrEqual(
      Number(previousCacheBytes),
    );
    expect(viewer).toHaveAttribute("data-camera", previousCamera);
    expect(screen.queryByRole("button", { name: /^Specimen, Segmentation/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(updateWorkspace).toHaveBeenCalledTimes(2));
    expect(updateWorkspace.mock.calls).toEqual([
      [{ expected_revision: 0, sources: [], results: [{
        id: snapshot.results[0].id,
        revision_hash: snapshot.results[0].revision_hash,
        visible: false,
      }] }],
      [{ expected_revision: 1, sources: [], results: [{
        id: snapshot.results[0].id,
        revision_hash: snapshot.results[0].revision_hash,
        visible: true,
      }] }],
    ]);
    expect(await screen.findByRole("button", { name: /Segmentation/i })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Image viewer: Specimen")).toBe(viewer);
    expect(viewer).toHaveAttribute("data-camera", previousCamera);
  });

  it("retains workspace undo while restarting interrupted display preparation", async () => {
    let finishClear!: () => void;
    let rejectDefaults!: (error: Error) => void;
    let delayed = false;
    const cleared: ResearchSnapshot = {
      ...snapshot,
      results: [],
      workspace: {
        revision: 1,
        closed_sources: [],
        hidden_results: snapshot.results,
      },
    };
    const restored: ResearchSnapshot = {
      ...snapshot,
      workspace: { revision: 2, closed_sources: [], hidden_results: [] },
    };
    const updateWorkspace = vi.fn((request) => {
      if (request.expected_revision === 0) {
        return new Promise<ResearchSnapshot>((resolve) => {
          finishClear = () => resolve(cleared);
        });
      }
      return Promise.resolve(restored);
    });
    const desktop = api({ updateWorkspace });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_defaults" && !delayed) {
        delayed = true;
        return new Promise((_, reject) => { rejectDefaults = reject; });
      }
      return original(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    const main = await screen.findByRole("main", { name: "Research workspace" });
    await waitFor(() => expect(delayed).toBe(true));

    fireEvent.click(screen.getByText("Manage images & results"));
    fireEvent.click(screen.getByRole("button", { name: "Clear image results" }));
    await waitFor(() => expect(updateWorkspace).toHaveBeenCalledOnce());
    expect(main).toHaveAttribute("inert");
    rejectDefaults(new Error("Wait for the study to finish opening."));
    await Promise.resolve();
    finishClear();

    expect(await screen.findByText("Results cleared from list.")).toBeVisible();
    await waitFor(() => expect(main).not.toHaveAttribute("inert"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await screen.findByLabelText("Image viewer: Specimen");
    const undo = screen.getByRole("button", { name: "Undo" });
    await waitFor(() => expect(undo).toBeEnabled());
    fireEvent.click(undo);

    await waitFor(() => expect(updateWorkspace).toHaveBeenCalledTimes(2));
    expect(updateWorkspace).toHaveBeenLastCalledWith({
      expected_revision: 1,
      sources: [],
      results: [{
        id: snapshot.results[0].id,
        revision_hash: snapshot.results[0].revision_hash,
        visible: true,
      }],
    });
    expect(await screen.findByRole("button", { name: /Segmentation/i })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("restarts pending display preparation after a cancelled image picker and ignores its abandoned failure", async () => {
    let finishPicker!: (value: null) => void;
    let rejectDefaults!: (error: Error) => void;
    let delayed = false;
    const openImages = vi.fn(() => new Promise<null>((resolve) => { finishPicker = resolve; }));
    const desktop = api({ openImages });
    const original = desktop.execute;
    desktop.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_defaults" && !delayed) {
        delayed = true;
        return new Promise((_, reject) => { rejectDefaults = reject; });
      }
      return original(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    const main = await screen.findByRole("main", { name: "Research workspace" });
    await waitFor(() => expect(delayed).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Add images…" }));
    await waitFor(() => expect(openImages).toHaveBeenCalledOnce());
    expect(main).toHaveAttribute("inert");
    await act(async () => {
      rejectDefaults(new Error("Wait for the study to finish opening."));
    });
    expect(main).toHaveAttribute("inert");
    await act(async () => { finishPicker(null); });
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(Number(viewer.getAttribute("data-cache-bytes"))).toBeGreaterThan(0));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(main).not.toHaveAttribute("inert");
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Specimen");
  });

  it("resets a volume projection before requesting a newly selected RGB source", async () => {
    const rgbSource = {
      id: "e".repeat(32),
      name: "RGB slide",
      sha256: "f".repeat(64),
      metadata: {
        format: "PNG",
        dimensions: { x: 80, y: 60, z: 1, t: 1, c: 3 },
        levels: [
          {
            index: 0,
            dimensions: { x: 80, y: 60, z: 1, t: 1, c: 3 },
          },
        ],
        channel_names: ["R", "G", "B"],
        sample_semantics: "RGB" as const,
      },
    };
    const switchedSnapshot: ResearchSnapshot = {
      ...snapshot,
      sources: [...snapshot.sources, rgbSource],
    };
    const execute = vi.fn((operation: string, _request: Record<string, unknown>) =>
      operation === "view"
        ? Promise.resolve({ image: "data:image/png;base64,view" })
        : Promise.resolve({}),
    );
    render(
      <ResearchWorkbench
        api={api({
          getSnapshot: vi.fn().mockResolvedValue(switchedSnapshot),
          execute,
        })}
        onBack={vi.fn()}
      />,
    );

    // The source's saved settings must finish hydrating before the user changes
    // its projection; this test then checks the subsequent source transition.
    await waitFor(() => expect(execute).toHaveBeenCalledWith("view",
      expect.objectContaining({ source_id: snapshot.sources[0].id })));
    fireEvent.change(await screen.findByLabelText("Display scope"), {
      target: { value: "max" },
    });
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "view",
        expect.objectContaining({
          source_id: snapshot.sources[0].id,
          projection: "max",
        }),
      ),
    );

    const originalSourceButton = screen.getByRole("button", {
      name: /Specimen/,
    });
    const rgbSourceButton = screen.getByRole("button", { name: /RGB slide/ });
    fireEvent.click(rgbSourceButton);
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "view",
        expect.objectContaining({ source_id: rgbSource.id }),
      ),
    );
    const rgbRequests = execute.mock.calls
      .filter(
        ([operation, request]) =>
          operation === "view" && request.source_id === rgbSource.id,
      )
      .map(([, request]) => request);
    expect(rgbRequests).not.toHaveLength(0);
    expect(originalSourceButton).not.toHaveAttribute("aria-current");
    expect(rgbSourceButton).toHaveAttribute("aria-current", "true");
    for (const request of rgbRequests) {
      expect(request).not.toHaveProperty("projection");
      expect(request.selection).not.toHaveProperty("z_stop");
    }
    expect(screen.queryByText(/Choose a Z stop/)).not.toBeInTheDocument();
  });

  it("never carries a saved camera across source hydration and restores it for its own source", async () => {
    const compactSource = {
      id: "e".repeat(32),
      name: "Compact RGB source",
      sha256: "f".repeat(64),
      metadata: {
        format: "PNG",
        dimensions: { x: 40, y: 30, z: 1, t: 1, c: 3 },
        levels: [{ index: 0, dimensions: { x: 40, y: 30, z: 1, t: 1, c: 3 } }],
        channel_names: ["R", "G", "B"],
        sample_semantics: "RGB" as const,
      },
    };
    const largeSource = {
      ...snapshot.sources[0],
      metadata: {
        ...snapshot.sources[0].metadata,
        dimensions: { x: 1_000, y: 800, z: 3, t: 1, c: 2 },
        levels: [{ index: 0, dimensions: { x: 1_000, y: 800, z: 3, t: 1, c: 2 } }],
      },
    };
    const switchedSnapshot: ResearchSnapshot = {
      ...snapshot,
      sources: [largeSource, compactSource],
    };
    const largeCamera = { x: 800, y: 600, scale: 1 };
    const views = new Map([
      [largeSource.id, {
        source_id: largeSource.id,
        source_sha256: largeSource.sha256,
        revision: 0,
        state: {
          interpretation: "auto" as const,
          channels: [{ channel: 0, low: 0, high: 255, gamma: 1, color: "#ffffff", opacity: 1, visible: true }],
          projection: "plane" as const,
          selection: { level: 0, t: 0, c: 0, z: 1, x: 0, y: 0, width: 1_000, height: 800 },
          camera: largeCamera,
          rgb_mapping: null,
        },
      }],
      [compactSource.id, {
        source_id: compactSource.id,
        source_sha256: compactSource.sha256,
        revision: 0,
        state: null,
      }],
    ]);
    const desktop = api({ getSnapshot: vi.fn().mockResolvedValue(switchedSnapshot) });
    const originalExecute = desktop.execute;
    const calls: Array<{ operation: string; sourceId: string; camera?: { x: number; y: number; scale: number } | null }> = [];
    desktop.execute = vi.fn(async (operation, request) => {
      const sourceId = String(request.source_id ?? "");
      if (operation === "source_view") {
        calls.push({ operation, sourceId });
        return structuredClone(views.get(sourceId));
      }
      if (operation === "save_source_view") {
        const state = request.state as { camera: { x: number; y: number; scale: number } | null };
        calls.push({ operation, sourceId, camera: structuredClone(state.camera) });
        if (sourceId === compactSource.id && state.camera &&
          (state.camera.x < -40 || state.camera.x > 80))
          throw new Error("camera x must be between -40 and 80");
        const prior = views.get(sourceId)!;
        const saved = {
          ...prior,
          revision: Number(request.expected_revision) + 1,
          state: structuredClone(request.state),
        };
        views.set(sourceId, saved as typeof prior);
        return saved;
      }
      return originalExecute(operation, request);
    });
    render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    const firstViewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(JSON.parse(firstViewer.getAttribute("data-camera")!)).toEqual(largeCamera));
    fireEvent.click(screen.getByRole("button", { name: /Compact RGB source/ }));
    const compactViewer = await screen.findByLabelText("Image viewer: Compact RGB source");
    await waitFor(() => {
      const camera = JSON.parse(compactViewer.getAttribute("data-camera")!);
      expect(camera.y).toBe(15);
      expect(camera.x).not.toBe(largeCamera.x);
    });
    await waitFor(() => expect(calls.some((call) => call.operation === "save_source_view" &&
      call.sourceId === compactSource.id)).toBe(true));
    const compactSaves = calls.filter((call) => call.operation === "save_source_view" &&
      call.sourceId === compactSource.id);
    expect(compactSaves.every((call) => call.camera?.x !== largeCamera.x)).toBe(true);
    expect(calls.findIndex((call) => call.operation === "save_source_view" && call.sourceId === largeSource.id))
      .toBeLessThan(calls.findIndex((call) => call.operation === "source_view" && call.sourceId === compactSource.id));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Specimen/ }));
    const restored = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(JSON.parse(restored.getAttribute("data-camera")!)).toEqual(largeCamera));
    expect(calls.findIndex((call) => call.operation === "save_source_view" && call.sourceId === compactSource.id))
      .toBeLessThan(calls.findLastIndex((call) => call.operation === "source_view" && call.sourceId === largeSource.id));
  });

  it("adopts batch display revisions without autosaving stale source-view state", async () => {
    let revision = 0;
    let currentColor = "#ffffff";
    const savedExpectedRevisions: number[] = [];
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      const source = snapshot.sources[0];
      if (operation === "source_view") return {
        source_id: source.id,
        source_sha256: source.sha256,
        revision,
        state: null,
      };
      if (operation === "save_source_view") {
        expect(request.expected_revision).toBe(revision);
        savedExpectedRevisions.push(Number(request.expected_revision));
        revision += 1;
        return {
          source_id: source.id,
          source_sha256: source.sha256,
          revision,
          state: request.state,
        };
      }
      if (operation === "batch_channel_colors") {
        const expected = request.expected_revisions as Record<string, number> | undefined;
        const previewOnly = request.preview_only === true;
        const restore = request.mapping_mode === "restore";
        if (!previewOnly || restore) expect(expected).toEqual({ [source.id]: revision });
        const targetColor = restore
          ? ((request.restore_palettes as Record<string, Array<{ color: string }>>)[source.id][0].color)
          : (request.color_map as Record<string, string>)["0"];
        const changed = targetColor !== currentColor;
        const oldColor = currentColor;
        if (!previewOnly && changed) {
          currentColor = targetColor;
          revision += 1;
        }
        return {
          preview_only: previewOnly,
          total_sources: 1,
          applicable_count: changed ? 1 : 0,
          applied_count: !previewOnly && changed ? 1 : 0,
          skipped_count: 0,
          affected_sources: [{
            source_id: source.id,
            source_name: source.name,
            revision,
            status: changed ? (previewOnly ? "ready" : "applied") : "unchanged",
            reason: null,
            changes: changed ? [{
              channel: 0,
              channel_name: "DAPI",
              old_color: oldColor,
              new_color: targetColor,
            }] : [],
          }],
          previous_palettes: { [source.id]: [{ channel: 0, color: oldColor }] },
          new_revisions: { [source.id]: revision },
        };
      }
      return viewerContractResponse(operation, request, snapshot) ?? {};
    });
    const desktop = {
      getSnapshot: vi.fn(async () => snapshot),
      execute,
      onSnapshot: vi.fn(() => () => {}),
      onEvent: vi.fn(() => () => {}),
      logClientEvent: vi.fn(async () => {}),
    } as unknown as ResearchDesktopApi;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    onTestFinished(() => { vi.useRealTimers(); });
    await act(async () => { render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />); });
    const low = screen.getByLabelText("Channel 1 low");
    const editLow = (value: string) => {
      fireEvent.change(low, { target: { value } });
      fireEvent.keyDown(low, { key: "Enter" });
    };
    editLow("7");
    expect(savedExpectedRevisions).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy colours to images…" })); });
    expect(screen.getByRole("dialog", { name: "Apply channel colours" })).toBeVisible();
    expect(savedExpectedRevisions).toEqual([0]);
    fireEvent.change(screen.getByRole("combobox", { name: "Palette preset" }), {
      target: { value: "fluorescence-4" },
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Apply colour to 1 image" })); });
    expect(screen.getByText(/Applied channel colours to 1 image/)).toBeVisible();
    expect(currentColor).toBe("#0000ff");
    expect(screen.getByLabelText("Channel 1 color")).toHaveValue("#0000ff");

    // Let the source-view debounce and the dialog's success dismissal both run.
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(savedExpectedRevisions).toEqual([0]);
    expect(revision).toBe(2);
    expect(screen.queryByRole("dialog", { name: "Apply channel colours" })).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo colour copy" })); });
    expect(screen.getByText(/Restored previous colours for 1 image\./)).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(savedExpectedRevisions).toEqual([0]);
    expect(currentColor).toBe("#ffffff");
    expect(screen.getByLabelText("Channel 1 color")).toHaveValue("#ffffff");
    expect(revision).toBe(3);

    editLow("8");
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(savedExpectedRevisions).toEqual([0, 3]);
    expect(revision).toBe(4);
    expect(execute).toHaveBeenCalledWith("save_source_view", expect.objectContaining({
      expected_revision: 3,
      state: expect.objectContaining({ channels: expect.arrayContaining([expect.objectContaining({
        channel: 0, low: 8, color: "#ffffff",
      })]) }),
    }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps whole-slide camera tiles independent from the declared analysis region", async () => {
    const dimensions = { x: 5000, y: 4000, z: 1, t: 1, c: 1, s: 3 };
    const wsiSnapshot: ResearchSnapshot = {
      ...snapshot,
      sources: [{
        id: "e".repeat(32),
        name: "Public RGB slide",
        sha256: "f".repeat(64),
        source_kind: "whole_slide",
        metadata: {
          format: "NDPI",
          dimensions,
          levels: [{ index: 0, dimensions }],
          channel_names: ["Source RGB samples"],
          sample_semantics: "RGB",
        },
      }],
      results: [],
    };
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      if (operation === "view")
        return { image: "data:image/png;base64,view", selection: request.selection };
      if (operation === "tissue_preview")
        return {
          adopted: false,
          image: "data:image/png;base64,tissue",
          region_count: 0,
          measurements: [],
          provenance: { tissue_mask: { initial_mask_fraction: 0 } },
        };
      return {};
    });
    render(<ResearchWorkbench api={api({
      getSnapshot: vi.fn().mockResolvedValue(wsiSnapshot),
      execute,
    })} onBack={vi.fn()} />);

    await screen.findByLabelText("Image viewer: Public RGB slide");
    await openTool("Analyze", "Analyze");
    expect(screen.getByRole("button", { name: "Whole image" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("5,000 × 4,000 px, 1 plane")).toBeVisible();
    await openTool("View", "Display");
    fireEvent.change(screen.getByLabelText("Width"), { target: { value: "2048" } });
    fireEvent.blur(screen.getByLabelText("Width"));
    fireEvent.change(screen.getByLabelText("Height"), { target: { value: "2048" } });
    fireEvent.blur(screen.getByLabelText("Height"));
    expect(screen.getByLabelText("Width")).toHaveValue("2048");
    expect(screen.getByLabelText("Height")).toHaveValue("2048");
    await openTool("Analyze", "Analyze");
    expect(screen.getByRole("button", { name: "Region" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/2,048 × 2,048 px, 1 plane, X 0, Y 0/)).toBeVisible();
    for (const request of execute.mock.calls.filter(([operation]) => operation === "view").map(([, value]) => value))
      expect(request.selection).not.toMatchObject({ width: 2048, height: 2048 });
    fireEvent.change(screen.getByLabelText("Segmentation model"), { target: { value: "stain" } });
    fireEvent.change(screen.getByLabelText("Tissue control or review criterion"), {
      target: { value: "Declared technical control" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview tissue mask" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith(
      "tissue_preview",
      expect.objectContaining({ selection: expect.objectContaining({ width: 2048, height: 2048 }) }),
    ));
  });

  it("preserves a valid projection and display range while the camera chooses pyramid levels", async () => {
    const pyramidSnapshot: ResearchSnapshot = {
      ...snapshot,
      sources: snapshot.sources.map((source) => ({
        ...source,
        metadata: {
          ...source.metadata,
          dimensions: { x: 1280, y: 960, z: 3, t: 1, c: 2 },
          levels: [
            {
              index: 0, dimensions: { x: 1280, y: 960, z: 3, t: 1, c: 2 },
            },
            {
              index: 1, dimensions: { x: 640, y: 480, z: 3, t: 1, c: 2 },
            },
          ],
        },
      })),
    };
    const singleLevelSource = {
      ...pyramidSnapshot.sources[0],
      id: "e".repeat(32),
      name: "Single-level source",
      metadata: {
        ...pyramidSnapshot.sources[0].metadata,
        levels: [pyramidSnapshot.sources[0].metadata.levels![0]],
      },
    };
    pyramidSnapshot.sources.push(singleLevelSource);
    const execute = vi.fn((operation: string, _request: Record<string, unknown>) =>
      operation === "view"
        ? Promise.resolve({ image: "data:image/png;base64,view" })
        : Promise.resolve({}),
    );
    render(
      <ResearchWorkbench
        api={api({
          getSnapshot: vi.fn().mockResolvedValue(pyramidSnapshot),
          execute,
        })}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByText("DAPI", { selector: ".source-display summary span" }));
    const low = await screen.findByLabelText("Channel 1 low");
    fireEvent.change(low, {
      target: { value: "7" },
    });
    fireEvent.blur(low);
    fireEvent.change(screen.getByLabelText("Display scope"), {
      target: { value: "max" },
    });
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "view",
        expect.objectContaining({ projection: "max" }),
      ),
    );

    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(viewer).toHaveAttribute("data-auto-level", "1"));
    for (let index = 0; index < 2; index += 1)
      fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(viewer).toHaveAttribute("data-auto-level", "0"));
    expect(screen.getByLabelText("Display scope")).toHaveValue("max");
    expect(screen.getByLabelText("Channel 1 low")).toHaveValue("7");
    fireEvent.click(screen.getByRole("button", { name: /Single-level source/ }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("view",
      expect.objectContaining({ source_id: singleLevelSource.id })));
    const changedSourceRequests = execute.mock.calls.filter(
      ([operation, request]) => operation === "view" && request.source_id === singleLevelSource.id,
    ).map(([, request]) => request);
    for (const request of changedSourceRequests) {
      expect(request.selection).toMatchObject({ level: 0 });
      expect(request).not.toHaveProperty("projection");
      expect(request.selection).not.toHaveProperty("z_stop");
    }
  });

  it("reports model-import failures and binds explicit recovery to the selected model", async () => {
    const modelId = "e".repeat(32);
    const bridge = api({
      importModel: vi.fn().mockRejectedValue(new Error("Selected package differs from this model")),
      execute: vi.fn(async (operation: string) => operation === "model_list" ? {
        models: [{ model_id: modelId, package: { id: "Portable model", version: "1" },
          availability: { state: "reimport-required" }, technical_compatibility: "historical" }],
      } : operation === "view" ? { image: "data:image/png;base64,one" } : {}),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Model");
    fireEvent.change(await screen.findByLabelText("Model package"), { target: { value: modelId } });
    fireEvent.click(await screen.findByRole("button", { name: "Re-import model package…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Selected package differs from this model");
    expect(bridge.importModel).toHaveBeenCalledWith(expect.any(Number), modelId);
    expect(screen.getByRole("button", { name: "Import model package…" })).toBeEnabled();
  });

  it("chooses the working-memory budget before importing a managed package", async () => {
    const bridge = api({ importModel: vi.fn().mockResolvedValue({}) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Model");
    expect(screen.getByRole("heading", { name: "No model packages in this study." })).toBeVisible();
    fireEvent.click(screen.getByText("Local import memory, 512 MiB"));
    fireEvent.change(screen.getByLabelText("Model working memory"), {
      target: { value: String(2 * 1024 ** 3) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import model package…" }));
    await waitFor(() =>
      expect(bridge.importModel).toHaveBeenCalledWith(2 * 1024 ** 3, undefined),
    );
  });

  it("lets a researcher open, measure and close a Leica emission scan without making a study", async () => {
    const initial = {
      source_name: "flower.lif", preview_id: "file-1",
      scan: { schema: "loci.lif-emission/v1", source_sha256: "a".repeat(64), width: 6, height: 4,
        bit_depth: 16, display_max: 20, roi: [0, 0, 6, 4],
        bands: [420, 430].map((start_nm, i) => ({ start_nm, end_nm: start_nm + 20, minimum: 0,
          maximum: 20, sum: i ? 40 : 20, at_ceiling: 0, preview: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==" })) },
    };
    const region = [2, 1, 3, 2];
    const measureLifRegion = vi.fn().mockResolvedValueOnce({ ...initial.scan, roi: region,
      bands: initial.scan.bands.map(({ preview: _, ...rest }) => rest) });
    const closeLifPreview = vi.fn().mockResolvedValue(undefined);
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(null), measureLifRegion, closeLifPreview,
      openImages: vi.fn().mockResolvedValue(initial), convertVendor: vi.fn() });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open images" }));
    const spectrum = within(await screen.findByRole("region", { name: "Emission scan" }));
    expect(spectrum.getByRole("slider")).toHaveAttribute("aria-valuenow", "2");
    fireEvent.click(spectrum.getByText("Area coordinates"));
    for (const [i, name] of ["X", "Y", "Width", "Height"].entries())
      fireEvent.change(spectrum.getByLabelText("Area " + name), { target: { value: String(region[i]) } });
    fireEvent.click(spectrum.getByRole("button", { name: "Measure area" }));
    expect(await spectrum.findByText("Area 3 × 2")).toBeVisible();
    expect(measureLifRegion).toHaveBeenCalledExactlyOnceWith({ preview_id: "file-1", roi: region });
    expect(spectrum.getByRole("slider")).toHaveAttribute("aria-valuetext", "430–450 nm, raw mean 6.66667");
    fireEvent.click(screen.getByRole("button", { name: "Back to start" }));
    expect(await screen.findByRole("button", { name: "Open images" })).toBeEnabled();
    expect(closeLifPreview).toHaveBeenCalledExactlyOnceWith("file-1");
    expect(bridge.createStudy).not.toHaveBeenCalled();
    expect(bridge.convertVendor).not.toHaveBeenCalled();
  });

  it("opens vendor conversion from welcome only after the user chooses a new study", async () => {
    const empty = { ...snapshot, sources: [], results: [] };
    const createStudy = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(empty);
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(null), createStudy,
      inspectVendor: vi.fn(), convertVendor: vi.fn() });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const action = await screen.findByRole("button", { name: "Convert vendor images" });
    fireEvent.click(action);
    await waitFor(() => expect(createStudy).toHaveBeenCalledOnce());
    await waitFor(() => expect(action).toBeEnabled());
    expect(screen.getByRole("heading", { name: "Open data" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Choose vendor image…" })).toBeNull();
    fireEvent.click(action);
    expect(await screen.findByRole("button", { name: "Choose vendor image…" })).toBeEnabled();
    expect(createStudy).toHaveBeenCalledTimes(2);
    expect(bridge.inspectVendor).not.toHaveBeenCalled();
    expect(bridge.convertVendor).not.toHaveBeenCalled();
  });

  it("opens the offline example as a normal source-only study and shows bound guidance", async () => {
    const practice = {
      ...snapshot,
      project: { title: "Synthetic shapes practice", first_study: {
        example_id: "synthetic-shapes-v1", source_id: snapshot.sources[0].id, source_sha256: snapshot.sources[0].sha256,
      } },
      results: [],
    };
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(null), tryExample: vi.fn().mockResolvedValue(practice) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Try a synthetic example" }));
    expect(await screen.findByText("Measure three rectangles")).toBeVisible();
    expect(bridge.tryExample).toHaveBeenCalledWith();
    expect(bridge.execute).not.toHaveBeenCalledWith("run_recipe", expect.anything());
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    expect(screen.queryByText(/segmentation,/)).not.toBeInTheDocument();
  });

  it("defers pixel-dependent annotation setup during portable import and restores it after exact relinking", async () => {
    const available: ResearchSnapshot = { ...snapshot, results: snapshot.results.map((result) => ({ ...result, review: { disposition: "reviewed" } })) };
    const missing: ResearchSnapshot = { ...available, sources: available.sources.map((source) => ({ ...source, locator_state: "relink-required" })) };
    let current = available;
    const bridge = api({ getSnapshot: vi.fn(async () => current),
      importStudy: vi.fn(async () => { current = missing; return missing; }),
      relinkSource: vi.fn(async () => { current = available; return available; }),
    });
    const original = bridge.execute;
    const unavailableReads: string[] = [];
    const annotation = { id: "stored-point", kind: "point", points: [{ x: 10, y: 12 }],
      label: "Stored source annotation", color: "#ffd36a", z: 0, t: 0, length: null, area: null, unit: "px" };
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (current === missing && ["viewer_defaults", "viewer_tile", "viewer_volume", "source_annotations"].includes(operation)) {
        unavailableReads.push(operation);
        throw new Error("Source locator is unavailable after interchange; relink an exact local copy");
      }
      if (operation === "source_annotations") return { source_id: available.sources[0].id, source_sha256: available.sources[0].sha256,
        revision: 3, annotations: [annotation], can_undo: true, can_redo: false };
      return original(operation, request, options);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_tile", expect.anything(), expect.anything()));
    await openAdvancedTool("Import & share results");
    fireEvent.click(screen.getByRole("button", { name: "Import portable study" }));
    expect(await screen.findByText(/This source needs an exact local copy/)).toBeVisible();
    expect(unavailableReads).toEqual([]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(annotation.label)).not.toBeInTheDocument();
    const readsBeforeRelink = vi.mocked(bridge.execute).mock.calls.filter(([op]) => op === "viewer_defaults").length;
    const annotationsBeforeRelink = vi.mocked(bridge.execute).mock.calls.filter(([op]) => op === "source_annotations").length;
    fireEvent.click(screen.getAllByRole("button", { name: "Relink exact source" })[0]);
    await waitFor(() => expect(vi.mocked(bridge.execute).mock.calls.filter(([op]) => op === "viewer_defaults")).toHaveLength(readsBeforeRelink + 1));
    await waitFor(() => expect(Number(screen.getByLabelText("Image viewer: Specimen").getAttribute("data-cache-bytes"))).toBeGreaterThan(0));
    await openTool("Annotate", "Annotate");
    expect(await screen.findByText(annotation.label)).toBeVisible();
    expect(vi.mocked(bridge.execute).mock.calls.filter(([op]) => op === "source_annotations")).toHaveLength(annotationsBeforeRelink + 1);
    expect(screen.getByRole("button", { name: "Undo annotation" })).toBeEnabled();
    expect(current.results).toEqual(available.results);
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    expect(bridge.execute).not.toHaveBeenCalledWith("annotate_source", expect.anything());
    expect(unavailableReads).toEqual([]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("retains annotation setup errors for an available source", async () => {
    const bridge = api();
    const original = bridge.execute;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "source_annotations") throw new Error("Source contents changed; exact original bytes are required");
      return original(operation, request, options);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Source contents changed; exact original bytes are required");
  });
  it("keeps imported source pixels locked until exact relinking and then refreshes the same source ID", async () => {
    const missing: ResearchSnapshot = {
      ...snapshot,
      sources: snapshot.sources.map((source) => ({ ...source, locator_state: "relink-required" })),
      results: [],
    };
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(missing),
      relinkSource: vi.fn().mockResolvedValue({ ...snapshot, results: [] }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    expect(await screen.findByText(/This source needs an exact local copy/)).toBeVisible();
    const offline = screen.getByLabelText("Image viewer: Specimen");
    expect(offline).toHaveAttribute("data-prepared", "false");
    expect(offline.querySelector("canvas")).toBeNull();
    expect(offline.querySelector(".image-scale-bar")).toBeNull();
    for (const name of ["Compare A/B", "3D volume", "Load linked orthogonal crop", "Zoom in"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.getByRole("button", { name: "Image details" })).toBeEnabled();
    expect(bridge.execute).not.toHaveBeenCalledWith(
      "viewer_tile", expect.anything(), expect.anything(),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Relink exact source" }));
    await waitFor(() => expect(bridge.relinkSource).toHaveBeenCalledWith(snapshot.sources[0].id, "file"));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_tile", expect.objectContaining({
      source_id: snapshot.sources[0].id,
    }), expect.objectContaining({ viewer_lane: expect.stringMatching(/^image-viewport-/) })));
    expect(await screen.findByLabelText("Image viewer: Specimen")).toBeVisible();
    expect(screen.getByRole("button", { name: "Compare A/B" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeEnabled();
  });

  it.each([
    ["native", undefined, "file"],
    ["medical", { selection_kind: "series", file_count: 2 }, "dicom"],
    ["ome_zarr", undefined, "ome_zarr"],
  ])("routes direct recovery for %s and retains unavailable state after mismatch", async (kind, hint, picker) => {
    const missing = {
      ...snapshot,
      sources: snapshot.sources.map((source) => ({ ...source, source_kind: kind, relink_hint: hint, locator_state: "relink-required" })),
      results: [],
    } as ResearchSnapshot;
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(missing),
      relinkSource: vi.fn().mockRejectedValue(new Error("Relink rejected: selected bytes do not exactly match the source")),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const viewer = await screen.findByLabelText(`Image viewer: ${missing.sources[0].name}`);
    const relink = within(viewer).getByRole("button", { name: "Relink exact source" });
    fireEvent.click(relink);
    expect(await screen.findByRole("alert")).toHaveTextContent("do not exactly match");
    expect(bridge.relinkSource).toHaveBeenCalledWith(snapshot.sources[0].id, picker);
    expect(await screen.findByText(/This source needs an exact local copy/)).toBeVisible();
    expect(bridge.execute).not.toHaveBeenCalledWith("viewer_tile", expect.anything(), expect.anything());
  });

  it("renders real orthogonal planes and maps clicks using the returned crop shape", async () => {
    const execute = vi.fn(async (operation: string) =>
      operation === "volume_view"
        ? {
            planes: {
              xy: "data:image/png;base64,xy",
              xz: "data:image/png;base64,xz",
              yz: "data:image/png;base64,yz",
            },
            shape: [3, 48, 64],
            crosshair: [1, 24, 32],
            world_xyz: [32, 24, 1],
            value: 42,
          }
        : { image: "data:image/png;base64,view" },
    );
    const bridge = api({ execute });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    expect(container.querySelector(".research-orthogonal")).toBeNull();
    const loadButton = await screen.findByRole("button", { name: "Load linked orthogonal crop" });
    await waitFor(() => expect(loadButton).toBeEnabled());
    expect(loadButton.closest(".research-stage-actions")).not.toBeNull();
    expect(loadButton).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(loadButton);
    const pane = await screen.findByAltText("XZ orthogonal plane");
    expect(loadButton).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelector(".research-orthogonal")).not.toBeNull();
    expect(await screen.findByAltText("XY orthogonal plane")).toHaveAttribute(
      "src",
      "data:image/png;base64,xy",
    );
    expect(await screen.findByAltText("YZ orthogonal plane")).toBeVisible();
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: 20,
      width: 128,
      height: 60,
    } as DOMRect);
    fireEvent.click(pane, { clientX: 74, clientY: 65 });
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "volume_view",
        expect.objectContaining({ crosshair: [2, 24, 32] }),
      ),
    );
    expect(screen.getByText(/value: 42/)).toBeVisible();
    // A delayed refresh must not reopen a crop dismissed while pixels were loading.
    let releaseRefresh!: () => void;
    const refresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
    execute.mockImplementationOnce(async () => {
      await refresh;
      return { planes: { xy: "stale", xz: "stale", yz: "stale" }, shape: [3, 48, 64],
        crosshair: [1, 24, 32], world_xyz: [32, 24, 1], value: 99 };
    });
    fireEvent.click(screen.getByRole("button", { name: "Refresh crop" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide orthogonal crop" }));
    await act(async () => { releaseRefresh(); await refresh; });
    expect(container.querySelector(".research-orthogonal")).toBeNull();
    expect(loadButton).toHaveAttribute("aria-pressed", "false");
  });

  it("explains why a multi-Z RGB source cannot enter scalar 3D volume rendering", async () => {
    const rgbStudy = structuredClone(snapshot);
    rgbStudy.sources[0].name = "RGB Z stack";
    rgbStudy.sources[0].metadata = {
      ...rgbStudy.sources[0].metadata,
      sample_semantics: "RGB",
      dimensions: { x: 64, y: 48, z: 4, t: 1, c: 3 },
      levels: [{
        index: 0,
        dimensions: { x: 64, y: 48, z: 4, t: 1, c: 3 },
      }],
      channel_names: ["Red", "Green", "Blue"],
    };
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(rgbStudy),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);

    const volume = await screen.findByRole("button", { name: "3D volume" });
    expect(volume).toBeDisabled();
    expect(screen.getByText(/scalar|RGB/i, {
      selector: 'span[role="status"]',
    })).toBeVisible();
    fireEvent.click(volume);
    await Promise.resolve();
    expect(bridge.execute).not.toHaveBeenCalledWith(
      "viewer_volume",
      expect.anything(),
    );
  });

  it("renders a finite number of views after the receipt settles", async () => {
    const bridge = api();
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(vi.mocked(bridge.execute).mock.calls.some(
      ([operation]) => operation === "viewer_tile",
    )).toBe(true));
    const calls = vi.mocked(bridge.execute).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(vi.mocked(bridge.execute).mock.calls.length).toBe(calls);
    expect(calls).toBeLessThanOrEqual(5);
  });
  it("retries unreadable Recent work in place and clears matching startup diagnostics", async () => {
    const message = "Recent work could not be read. Check access to the application data folder and try again.";
    const ipc = (method: string) => new Error(`Error invoking remote method 'research:${method}': Error: ${message}`);
    let repaired = false;
    const getSnapshot = vi.fn(async () => { if (!repaired) throw ipc("snapshot"); return snapshot; });
    const sessionState = vi.fn(async () => { if (!repaired) throw ipc("session-state"); return { status: "empty" as const }; });
    const recoveryList = vi.fn(async () => { if (!repaired) throw ipc("recovery-list"); return []; });
    const bridge = api({ getSnapshot, sessionState, recoveryList });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const retry = await screen.findByRole("button", { name: "Retry Recent work" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText("No recent work yet")).not.toBeInTheDocument();
    repaired = true;
    fireEvent.click(retry);
    expect(await screen.findByText("No recent work yet")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(getSnapshot).toHaveBeenCalledOnce();
    expect(sessionState).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Open study" })).toBeEnabled();
  });

  it("shows restore failures even on the welcome screen", async () => {
    render(
      <ResearchWorkbench
        api={api({
          getSnapshot: vi
            .fn()
            .mockRejectedValue(new Error("Study schema is unsupported")),
        })}
        onBack={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Study schema is unsupported",
    );
  });
  it("blocks empty preprocessing drafts and previews the exact restored decimal", async () => {
    const bridge = api();
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Process");
    fireEvent.click(screen.getByRole("button", { name: "Add processing step" }));
    fireEvent.click(screen.getByRole("button", { name: "Gaussian blur" }));
    const sigma = screen.getByLabelText("Step 1 sigma");
    fireEvent.change(sigma, { target: { value: "" } });
    expect(sigma).toHaveValue("");
    expect(screen.getByRole("button", { name: "Preview recipe" })).toBeDisabled();
    expect(bridge.execute).not.toHaveBeenCalledWith("preview_recipe", expect.anything());
    for (const text of ["1", "1.", "1.25"]) {
      fireEvent.change(sigma, { target: { value: text } });
      expect(sigma).toHaveValue(text);
    }
    await waitFor(() => expect(screen.getByRole("button", { name: "Preview recipe" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Preview recipe" }));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("preview_recipe",
      expect.objectContaining({ recipe: expect.objectContaining({ steps: [{ op: "gaussian", sigma: 1.25 }] }) })));
  });
  function markerGateBridge(twoSources = false) {
    const second = { ...snapshot.sources[0], id: "7".repeat(32), sha256: "8".repeat(64), name: "Second scalar source" };
    const study = { ...structuredClone(snapshot), sources: twoSources ? [snapshot.sources[0], second] : snapshot.sources };
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(study), execute: vi.fn(async (operation, request) => {
      const source = study.sources.find((item) => item.id === request.source_id)!;
      if (operation === "channel_metadata") return { source_id: source.id, source_sha256: source.sha256,
        original_names: ["DAPI", "Marker"], revision: 0, basis: "explicit declarations",
        channels: [0, 1].map((index) => ({ index, name: index === 0 ? "DAPI" : "Marker", marker: "", fluorophore: "", declaration: "metadata" })) };
      return {};
    }) });
    return { bridge, study, second };
  }

  async function openUnfinishedMarkerGate(bridge: ResearchDesktopApi) {
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Quantify");
    expect(await screen.findByRole("list", { name: "Saved channels" })).toHaveTextContent("DAPI");
    const quantify = within(document.querySelector<HTMLElement>(".research-quantification")!);
    fireEvent.click(quantify.getByRole("button", { name: "Recipe & marker gates" }));
    fireEvent.click(quantify.getByRole("button", { name: "Add explicit gate" }));
    const input = quantify.getByLabelText("Gate 1 threshold");
    fireEvent.change(input, { target: { value: "-7.25" } });
    fireEvent.change(input, { target: { value: "-7.25e" } });
    return input;
  }

  it("blocks an unfinished marker gate across recipe preview, run, save and batch", async () => {
    const { bridge } = markerGateBridge();
    await openUnfinishedMarkerGate(bridge);
    await openTool("Analyze", "Process");
    const crop = screen.getByText("Preview recipe", { selector: "button" });
    expect(crop).toBeDisabled();
    fireEvent.click(crop);
    await openTool("Analyze", "Analyze");
    const run = screen.getByRole("button", { name: "Run recipe" });
    expect(run).toBeDisabled();
    fireEvent.click(run);
    await openTool("Results", "Study");
    const study = within(screen.getByRole("region", { name: "Study workspace" }));
    for (const button of [
      study.getByRole("button", { name: "Save recipe" }),
      study.getByRole("button", { name: "Preview" }),
      study.getByRole("button", { name: "Run batch" }),
    ]) {
      expect(button).toBeDisabled(); fireEvent.click(button);
    }
    expect(vi.mocked(bridge.execute).mock.calls.filter(([operation]) => ["preview_recipe", "run_recipe", "recipe"].includes(operation))).toHaveLength(0);
  });

  it("preserves an unfinished marker gate across assistant handoff and explicit recovery", async () => {
    const { bridge } = markerGateBridge();
    const input = await openUnfinishedMarkerGate(bridge);
    await openAdvancedTool("Connect an assistant");
    expect(screen.queryByLabelText("Exact recipe validation")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    expect(vi.mocked(bridge.execute).mock.calls.filter(([operation]) => ["preview_recipe", "run_recipe", "recipe", "validate_recipe"].includes(operation))).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Review marker gates" }));
    expect(screen.getByLabelText("Gate 1 threshold")).toBe(input);
    expect(input).toHaveValue("-7.25e");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("-7.25");
    fireEvent.change(input, { target: { value: "NaN" } });
    fireEvent.click(screen.getByText("Restore applied numbers"));
    expect(screen.getByLabelText("Gate 1 threshold")).toHaveValue("-7.25");
    await openTool("Analyze", "Analyze");
    await waitFor(() => expect(screen.getByRole("button", { name: "Run recipe" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Run recipe" }));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      recipe: expect.objectContaining({ gates: [expect.objectContaining({ threshold: -7.25 })] }),
    })));
  });

  it("discards only the uncommitted marker threshold on A→B→A source switches", async () => {
    const { bridge, study, second } = markerGateBridge(true);
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const navigation = await screen.findByRole("navigation", { name: "Task groups" });
    chooseTool(navigation, "Analyze", "Quantify");
    const quantify = () => within(document.querySelector<HTMLElement>(".research-quantification")!);
    expect(await quantify().findByRole("list", { name: "Saved channels" })).toHaveTextContent("DAPI");
    fireEvent.click(quantify().getByRole("button", { name: "Recipe & marker gates" }));
    fireEvent.click(quantify().getByText("Add explicit gate", { selector: "button" }));
    fireEvent.change(quantify().getByLabelText("Gate 1 threshold"), { target: { value: "-8.125" } });
    fireEvent.change(quantify().getByLabelText("Gate 1 threshold"), { target: { value: "" } });
    expect(quantify().getByLabelText("Gate 1 threshold")).toHaveValue("");
    expect(screen.getByText("Restore applied numbers")).toBeVisible();
    for (const id of [second.id, study.sources[0].id]) {
      fireEvent.click(document.querySelector<HTMLButtonElement>(`button[data-source-id="${id}"]`)!);
      expect(await quantify().findByRole("list", { name: "Saved channels" })).toHaveTextContent("DAPI");
      fireEvent.click(quantify().getByRole("button", { name: "Recipe & marker gates" }));
      expect(quantify().getByLabelText("Gate 1 threshold")).toHaveValue("-8.125");
      expect(screen.queryByText("Restore applied numbers")).not.toBeInTheDocument();
    }
    chooseTool(navigation, "Analyze", "Analyze");
    await waitFor(() => expect(screen.getByText("Run recipe", { selector: "button" })).toBeEnabled());
    fireEvent.click(screen.getByText("Run recipe", { selector: "button" }));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      source_id: study.sources[0].id, recipe: expect.objectContaining({ gates: [expect.objectContaining({ threshold: -8.125 })] }),
    })));
  });
  it("blocks invalid scientific drafts across study handoff until explicitly restored", async () => {
    const bridge = api();
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    const threshold = screen.getByLabelText("Threshold");
    fireEvent.change(threshold, { target: { value: "-1.2e" } });
    expect(threshold).toHaveValue("-1.2e");
    expect(screen.getByRole("button", { name: "Run recipe" })).toBeDisabled();
    await openTool("Results", "Study");
    expect(screen.getByText("Save recipe")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    expect(screen.getByText("Run batch")).toBeDisabled();
    fireEvent.click(screen.getByText("Restore applied numbers"));
    await waitFor(() => expect(screen.getByText("Save recipe")).toBeEnabled());
    await openTool("Analyze", "Analyze");
    fireEvent.change(screen.getByLabelText("Threshold"), { target: { value: "-0.123456789" } });
    const minimum = screen.getByLabelText("Minimum object measure");
    fireEvent.change(minimum, { target: { value: "-0.75" } });
    expect(minimum).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Run recipe" })).toBeDisabled();
    fireEvent.change(minimum, { target: { value: "0.75" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Run recipe" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Run recipe" }));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("run_recipe",
      expect.objectContaining({ recipe: expect.objectContaining({ segmentation: expect.objectContaining({ threshold: -0.123456789, min_size: 0.75 }) }) })));
  });
  function holdSourceView(bridge: ResearchDesktopApi) {
    const execute = bridge.execute;
    let releaseSourceView!: () => void;
    const sourceView = new Promise<void>((resolve) => { releaseSourceView = resolve; });
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "source_view") await sourceView;
      return execute(operation, request, options);
    });
    return releaseSourceView;
  }

  it("previews ordered edits without adopting them and preserves the parameter", async () => {
    const bridge = api();
    const releaseSourceView = holdSourceView(bridge);
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Process");
    fireEvent.click(screen.getByRole("button", { name: "Add processing step" }));
    fireEvent.click(screen.getByRole("button", { name: "Gaussian blur" }));
    fireEvent.change(screen.getByLabelText("Step 1 sigma"), {
      target: { value: "2.5" },
    });
    const preview = screen.getByRole("button", { name: "Preview recipe" });
    expect(preview).toBeDisabled();
    fireEvent.click(preview);
    await act(async () => { releaseSourceView(); });
    expect(preview).toBeEnabled();
    expect(bridge.execute).not.toHaveBeenCalledWith("preview_recipe", expect.anything());
    await act(async () => { fireEvent.click(preview); });
    expect(bridge.execute).toHaveBeenCalledWith(
      "preview_recipe",
      expect.objectContaining({
        source_id: snapshot.sources[0].id,
        selection: { level: 0, t: 0, c: 0, z: 1, x: 0, y: 0, width: 64, height: 48 },
        recipe: expect.objectContaining({
          steps: [{ op: "gaussian", sigma: 2.5 }],
        }),
      }),
    );
    expect(bridge.execute).not.toHaveBeenCalledWith(
      "run_recipe",
      expect.anything(),
    );
  });

  it("keeps a filtered image without applying segmentation or changing the working recipe", async () => {
    const bridge = api();
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    fireEvent.change(screen.getByLabelText("Threshold"), { target: { value: "450" } });
    await openTool("Analyze", "Process");
    const keep = { name: "Keep processed image" };
    expect(screen.queryByRole("button", keep)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add processing step" }));
    fireEvent.click(screen.getByRole("button", { name: "Gaussian blur" }));
    expect(screen.queryByRole("button", { name: "Move step 1 up" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move step 1 down" })).toBeNull();
    const sigma = screen.getByLabelText("Step 1 sigma");
    fireEvent.change(sigma, { target: { value: "-" } });
    expect(screen.getByRole("button", keep)).toBeDisabled();
    fireEvent.change(sigma, { target: { value: "2.5" } });
    await waitFor(() => expect(screen.getByRole("button", keep)).toBeEnabled());
    await act(async () => { fireEvent.click(screen.getByRole("button", keep)); });
    expect(bridge.execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      source_id: snapshot.sources[0].id,
      selection: expect.objectContaining({ c: 0, x: 0, y: 0, width: 64, height: 48 }),
      recipe: expect.objectContaining({ segmentation: null, measurement_channels: [0], gates: [],
        steps: [{ op: "gaussian", sigma: 2.5 }] }),
    }));
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    await openTool("Analyze", "Analyze");
    expect(screen.getByLabelText("Threshold")).toHaveValue("450");
  });

  it("handles Preprocess scope/cancel/source switch, reordered preview, and collapsed bottom Memory section", async () => {
    const secondSource = {
      ...snapshot.sources[0],
      id: "c".repeat(32),
      sha256: "d".repeat(64),
      name: "Second 2D",
      metadata: {
        ...snapshot.sources[0].metadata,
        dimensions: { x: 128, y: 96, z: 1, t: 1, c: 1 },
        levels: [
          {
            index: 0,
            dimensions: { x: 128, y: 96, z: 1, t: 1, c: 1 },
            calibration: null,
          },
        ],
      },
    };
    const twoSourceStudy: ResearchSnapshot = {
      ...structuredClone(snapshot),
      sources: [snapshot.sources[0], secondSource],
    };
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(twoSourceStudy),
    });
    // A missing preflight is an error and expands Memory when its debounce
    // expires. Exercise the successful estimate for each source explicitly.
    const execute = bridge.execute;
    bridge.execute = vi.fn(async (operation, request) => {
      if (operation !== "recipe_preflight") return execute(operation, request);
      const source = twoSourceStudy.sources.find(item => item.id === request.source_id)!;
      return {
        source_id: source.id, source_sha256: source.sha256,
        working_bytes: (request.recipe as { working_bytes: number }).working_bytes,
        maximum_working_bytes: RECIPE_BUDGETS.at(-1), estimate_basis: "loci.recipe-working-bytes/v1",
        estimated_working_bytes: (source === secondSource ? 2 : 1) * 1024 ** 2, within_budget: true,
      };
    });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Process");
    const inspector = within(container.querySelector<HTMLElement>(".research-inspector")!);
    const resources = () => inspector.getByRole("region", { name: "Recipe resources" });
    expect(await within(resources()).findByText("1 MiB")).toBeInTheDocument();
    expect(inspector.getByRole("button", { name: "Preview recipe" })).toBeEnabled();

    // 1. Scope shows actual dimensions + Z for multi-Z source, and contextual drawing/cancel preserves scope
    const scopeRegion = inspector.getByRole("region", { name: "Analysis scope" });
    expect(within(scopeRegion).getByRole("button", { name: "Whole image" })).toHaveAttribute("aria-pressed", "true");
    expect(within(scopeRegion).getByText("64 × 48 px, 1 plane")).toBeInTheDocument();
    expect(within(scopeRegion).getByText("Z 2/3")).toBeInTheDocument();

    fireEvent.click(within(scopeRegion).getByRole("button", { name: "Region" }));
    expect(within(scopeRegion).getByText("Drag a rectangle on the image. Right-drag still pans.")).toBeInTheDocument();
    expect(within(scopeRegion).getByRole("button", { name: "Whole image" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(scopeRegion).getByRole("button", { name: "Cancel drawing" }));
    expect(within(scopeRegion).queryByText("Drag a rectangle on the image. Right-drag still pans.")).not.toBeInTheDocument();

    // Switching sources while drawing cancels drawing and updates scope readout (omitting Z for 2D source)
    fireEvent.click(within(scopeRegion).getByRole("button", { name: "Region" }));
    expect(within(scopeRegion).getByRole("button", { name: "Cancel drawing" })).toBeInTheDocument();
    fireEvent.click(container.querySelector<HTMLButtonElement>(`.source-browser button[data-source-id="${secondSource.id}"]`)!);
    expect(await inspector.findByText("128 × 96 px, 1 plane")).toBeInTheDocument();
    const updatedScope = inspector.getByRole("region", { name: "Analysis scope" });
    expect(within(updatedScope).getByText("128 × 96 px, 1 plane")).toBeInTheDocument();
    expect(within(updatedScope).queryByRole("button", { name: "Cancel drawing" })).not.toBeInTheDocument();
    expect(within(updatedScope).queryByText(/^Z \d/)).not.toBeInTheDocument();

    // 2. Memory sits after Preview recipe and starts collapsed
    const memorySection = resources();
    expect(await within(memorySection).findByText("2 MiB")).toBeInTheDocument();
    const preprocessing = within(container.querySelector<HTMLElement>(".preprocess-inspector")!);
    const previewBtn = preprocessing.getByRole("button", { name: "Preview recipe" });
    expect(previewBtn).toBeEnabled();
    expect(
      previewBtn.compareDocumentPosition(memorySection) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const memoryDetails = memorySection.querySelector("details")!;
    expect(memoryDetails.open).toBe(false);
    fireEvent.click(memorySection.querySelector("summary")!);
    expect(memoryDetails.open).toBe(true);

    // 3. Reordered pipeline steps with clip_negative on/off across duplicate ops send exact sequence to preview_recipe
    const pipelineRegion = preprocessing.getByRole("region", { name: "Processing pipeline" });
    const pipeline = within(pipelineRegion);
    const addSubtraction = () => {
      fireEvent.click(pipeline.getByRole("button", { name: "Add processing step" }));
      const chooser = within(pipelineRegion.querySelector<HTMLElement>(".preprocess-chooser")!);
      fireEvent.click(chooser.getByRole("button", { name: "Subtract constant" }));
    };
    addSubtraction();
    fireEvent.change(pipeline.getByLabelText("Step 1 value"), { target: { value: "5" } });
    fireEvent.click(pipeline.getByRole("checkbox", { name: "Clip negative values to zero" }));
    addSubtraction();
    fireEvent.change(pipeline.getByLabelText("Step 2 value"), { target: { value: "12" } });
    expect(pipeline.getByText("step 1 intensity")).toBeInTheDocument();
    fireEvent.click(pipeline.getByLabelText("Move step 2 up", { selector: "button" }));
    expect(pipeline.getByText("source intensity")).toBeInTheDocument();

    fireEvent.click(previewBtn);
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith(
        "preview_recipe",
        expect.objectContaining({
          source_id: secondSource.id,
          recipe: expect.objectContaining({
            steps: [
              { op: "subtract_constant", value: 12 },
              { op: "subtract_constant", value: 5, clip_negative: true },
            ],
          }),
        }),
      ),
    );
  });
  async function detachedPreprocessWorkbench(withResult = false) {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const source = snapshot.sources[0];
    const otherSource = { ...source, id: "7".repeat(32), sha256: "8".repeat(64), name: "Second scalar source" };
    const study = { ...structuredClone(snapshot), sources: [source, otherSource], results: withResult ? structuredClone(snapshot.results) : [] };
    let finishPreview!: (result: { image: string }) => void;
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(study),
      execute: vi.fn(async (operation, request) => {
        if (operation === "preview_recipe") return new Promise((resolve) => { finishPreview = resolve; });
        if (operation === "result") return resultPage(request, study.results);
        if (operation === "result_view") return resultView();
        return {};
      }),
    });
    let lifecycle!: Parameters<DisplayInspectorOwnerApi["onLifecycle"]>[0];
    let edit!: Parameters<DisplayInspectorOwnerApi["onEdit"]>[0];
    let binding!: DisplayInspectorBinding;
    let request = 0;
    const native: DisplayInspectorOwnerApi = {
      open: vi.fn(async (target) => {
        binding = { ...target, generation: 1 };
        lifecycle({ status: "opening", binding });
        lifecycle({ status: "open", binding });
        return binding;
      }),
      onLifecycle: (listener) => { lifecycle = listener; return () => {}; },
      onEdit: (listener) => { edit = listener; return () => {}; },
      focus: vi.fn(async () => {}), dock: vi.fn(async () => {}), revoke: vi.fn(async () => {}), publish: vi.fn(async () => {}),
    };
    vi.stubGlobal("lociDisplayInspectorOwner", native);
    const view = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Process");
    const send = (intent: PreprocessInspectorEdit) => act(() =>
      edit({ binding, action: { kind: "preprocess", request: ++request, edit: intent } }));
    const read = () => {
      const value = vi.mocked(native.publish).mock.calls.at(-1)![1];
      if (value.kind !== "preprocess") throw new Error("Expected Preprocess state");
      return value;
    };
    const dock = () => act(() => lifecycle({ binding, status: "closed", reason: "dock" }));
    const stage = within(view.container.querySelector<HTMLElement>("#research-image-stage")!);
    const inspector = within(view.container.querySelector<HTMLElement>(".research-inspector")!);
    const viewport = await stage.findByLabelText(`Image viewer: ${source.name}`);
    await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"), { container: viewport });
    const canvas = within(viewport).getByLabelText("Source image and bound annotations");
    const button = inspector.getByLabelText("Detach Preprocess", { selector: "button" });
    expect(button).toBeEnabled();
    dropPanelOutside(button.parentElement!);
    expect(native.open).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: "preprocess", sourceId: source.id, sourceSha256: source.sha256 }),
      expect.objectContaining({ kind: "preprocess" }), { atPointer: true, dropPoint: panelDropPoint },
    );
    expect(stage.getByLabelText("Focus Preprocess inspector", { selector: "button" })).toBeVisible();
    return { source, otherSource, bridge, native, view, stage, inspector, viewport, canvas, send, read, dock,
      binding: () => binding, finish: async (image: string) => act(async () => finishPreview({ image })) };
  }

  it("binds detached Preprocess channel changes and previews to the current scalar input", async () => {
    const { bridge, native, send, read, dock, finish } = await detachedPreprocessWorkbench();
    const initial = vi.mocked(native.open).mock.calls[0][1];
    if (initial.kind !== "preprocess") throw new Error("Expected Preprocess snapshot");
    const { revision } = initial;
    send({ kind: "channel", channel: 2, revision });
    send({ kind: "rgb-intensity", enabled: true, revision });
    expect(read().selection.c).toBe(0);
    expect(read().input).toMatchObject({ kind: "scalar", names: ["DAPI", "Marker"] });
    send({ kind: "channel", channel: 1, revision });
    expect(read().selection.c).toBe(1);
    expect(read().revision).toBeGreaterThan(revision);
    send({ kind: "channel", channel: 0, revision });
    send({ kind: "preview", revision });
    expect(bridge.execute).not.toHaveBeenCalledWith("preview_recipe", expect.anything());
    send({ kind: "preview", revision: read().revision });
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("preview_recipe", expect.objectContaining({
      selection: expect.objectContaining({ c: 1 }),
      recipe: expect.objectContaining({ measurement_channels: [0] }),
    })));
    await finish("data:image/png;base64,AA==");
    dock();
    expect(screen.getByLabelText("Recipe input")).toHaveValue("1");
    await openTool("Analyze", "Analyze");
    expect(screen.getByLabelText("Segmentation input")).toHaveValue("1");
  });

  it.each(["a saved result", "3D volume", "Compare A/B"])("keeps a valid pipeline runnable after Preprocess retires for %s", async (destination) => {
    const { native, binding, send, read, stage, inspector } = await detachedPreprocessWorkbench(destination === "a saved result");
    send({ kind: "add", op: "subtract_constant" });
    send({ kind: "draft", id: read().editor.rows[0].id, text: "7.5" });
    if (destination === "a saved result") await selectHistoryResult();
    else fireEvent.click(stage.getByRole("button", { name: destination }));
    await waitFor(() => expect(native.revoke).toHaveBeenCalledWith(binding()));
    if (destination === "a saved result") fireEvent.click(await stage.findByRole("button", { name: "Show source" }));
    else fireEvent.click(await stage.findByRole("button", { name: destination === "3D volume" ? "2D image" : "Exit A/B" }));
    expect(screen.queryByText(/Preprocess was interrupted/)).toBeNull();
    expect(screen.getByLabelText("Step 1 value")).toHaveValue("7.5");
    await waitFor(() => expect(inspector.getByRole("button", { name: "Preview recipe" })).toBeEnabled());
    await openTool("Analyze", "Analyze");
    expect(inspector.getByRole("button", { name: "Run recipe" })).toBeEnabled();
  });

  it("holds preview and Run for an unacknowledged detached draft lost during same-source retirement", async () => {
    const { native, binding, stage, inspector, view } = await detachedPreprocessWorkbench();
    vi.mocked(native.revoke).mockResolvedValueOnce("unavailable");
    fireEvent.click(stage.getByRole("button", { name: "Compare A/B", pressed: false }));
    fireEvent.click(stage.getByRole("button", { name: "Exit A/B", pressed: true }));
    const interruption = await screen.findByRole("alert");
    expect(native.revoke).toHaveBeenCalledWith(binding());
    expect(within(interruption).getByText(/Preprocess was interrupted/, { selector: "span" })).toBeVisible();
    const preview = within(view.container.querySelector<HTMLElement>(".preprocess-preview-section")!);
    expect(preview.getByRole("button", { name: "Preview recipe" })).toBeDisabled();
    await openTool("Analyze", "Analyze");
    const analysis = within(inspector.getByLabelText("Threshold").closest<HTMLElement>(".research-panel")!);
    const recovery = within(view.container.querySelector<HTMLElement>(".research-number-status")!);
    expect(analysis.getByRole("button", { name: "Run recipe" })).toBeDisabled();
    fireEvent.click(recovery.getByRole("button", { name: "Restore applied numbers" }));
    expect(interruption).not.toBeInTheDocument();
    expect(analysis.getByRole("button", { name: "Run recipe" })).toBeEnabled();
  });

  it("allows detached Preprocess to identify and restore invalid numbers from Analyze", async () => {
    const { bridge, read, send, finish } = await detachedPreprocessWorkbench();
    fireEvent.click(screen.getByRole("button", { name: "Show tools panel" }));
    await openTool("Analyze", "Analyze");
    const threshold = screen.getByLabelText("Threshold");
    fireEvent.change(threshold, { target: { value: "0.35" } });
    const appliedRevision = read().revision;
    fireEvent.change(threshold, { target: { value: "0.35e" } });
    expect(read()).toMatchObject({ previewDisabled: true, restoreNumbers: true });
    send({ kind: "restore-numbers", revision: appliedRevision });
    expect(read().restoreNumbers).toBe(true);
    send({ kind: "preview", revision: read().revision });
    expect(bridge.execute).not.toHaveBeenCalledWith("preview_recipe", expect.anything());
    send({ kind: "restore-numbers", revision: read().revision });
    expect(read()).toMatchObject({ previewDisabled: false, restoreNumbers: false });
    expect(screen.getByLabelText("Threshold")).toHaveValue("0.35");
    send({ kind: "preview", revision: read().revision });
    expect(bridge.execute).toHaveBeenCalledWith("preview_recipe", expect.objectContaining({
      recipe: expect.objectContaining({ segmentation: expect.objectContaining({ threshold: 0.35 }) }),
    }));
    await finish("data:image/png;base64,restored");
    await screen.findByRole("button", { name: "Show source" });
  });

  it("clears displayed crop previews and drops late responses when the recipe or tool changes", async () => {
    const { view, stage, inspector, viewport, send, read, dock, finish } = await detachedPreprocessWorkbench();
    const header = within(view.container.querySelector<HTMLElement>("main > header")!);
    const tools = inspector.getByLabelText("Task groups", { selector: "nav" });
    const image = within(viewport);
    send({ kind: "add", op: "subtract_constant" });
    send({ kind: "add", op: "gaussian" });
    const preview = () => send({ kind: "preview", revision: read().revision });
    const expectSource = () => waitFor(() => expect(image.queryByText(/^Preview,/)).toBeNull(), { container: viewport });
    preview();
    await finish("data:image/png;base64,first");
    await image.findByText(/^Preview,/);
    send({ kind: "move", id: read().editor.rows[1].id, delta: -1 });
    await expectSource();

    preview();
    send({ kind: "draft", id: read().editor.rows[0].id, text: "1.25" });
    await finish("data:image/png;base64,lateRecipe");
    await expectSource();

    preview();
    await finish("data:image/png;base64,second");
    await image.findByText(/^Preview,/);
    const sigma = read().editor.rows[0].id;
    send({ kind: "draft", id: sigma, text: "1e-" });
    expect(read().previewDisabled).toBe(true);
    await expectSource();
    send({ kind: "revert", id: sigma });
    await expectSource();

    preview();
    await finish("data:image/png;base64,third");
    await image.findByText(/^Preview,/);
    fireEvent.click(stage.getByLabelText("Show source", { selector: "button" }));
    await expectSource();
    preview();
    await finish("data:image/png;base64,beforeDisplay");
    await image.findByText(/^Preview,/);
    fireEvent.click(header.getByLabelText("Show tools panel", { selector: "button" }));
    chooseTool(tools, "View", "Display");
    await expectSource();

    preview();
    await finish("data:image/png;base64,beforeAnnotate");
    await image.findByText(/^Preview,/);
    preview();
    chooseTool(tools, "Annotate", "Annotate");
    await finish("data:image/png;base64,lateTool");
    await expectSource();
    chooseTool(tools, "Analyze", "Process");
    dock();
    await expectSource();
    expect(inspector.getByRole("button", { name: "Preview recipe" })).toBeEnabled();
    expect(canvasContext.drawImage.mock.calls.flat().some(
      (value) => value?.src?.startsWith?.("data:image/png;base64,late"),
    )).toBe(false);
  });

  it("cancels detached region drawing and its held pointer when changing tools or pressing Escape", async () => {
    const { view, stage, inspector, viewport, canvas, send, read } = await detachedPreprocessWorkbench();
    const header = within(view.container.querySelector<HTMLElement>("main > header")!);
    const tools = inspector.getByLabelText("Task groups", { selector: "nav" });
    const scope = read().selection;
    const draw = () => send({ kind: "draw", revision: read().revision });
    const startDrag = () => {
      fireEvent.pointerDown(canvas, { button: 0, clientX: 130, clientY: 140 });
      fireEvent.pointerMove(canvas, { button: 0, clientX: 310, clientY: 290 });
    };
    const releaseDrag = () => fireEvent.pointerUp(canvas, { button: 0, clientX: 310, clientY: 290 });
    draw();
    startDrag();
    fireEvent.keyDown(viewport, { key: "Escape" });
    expect(read().drawing).toBe(false);
    draw();
    releaseDrag();
    expect(read().selection).toEqual(scope);
    expect(read().drawing).toBe(true);

    startDrag();
    fireEvent.click(header.getByLabelText("Show tools panel", { selector: "button" }));
    chooseTool(tools, "View", "Display");
    releaseDrag();
    expect(read().drawing).toBe(false);
    expect(read().selection).toEqual(scope);
    expect(screen.queryByText(/Esc to cancel/)).toBeNull();
    expect(within(viewport).getByLabelText("Source image and bound annotations")).toBe(canvas);

    chooseTool(tools, "Analyze", "Analyze");
    const scopeControls = within(screen.getByRole("region", { name: "Analysis scope" }));
    fireEvent.click(scopeControls.getByRole("button", { name: "Region" }));
    expect(scopeControls.getByRole("button", { name: "Cancel drawing" })).toBeVisible();
    fireEvent.keyDown(viewport, { key: "Escape" });
    expect(scopeControls.getByRole("button", { name: "Region" })).toBeVisible();

    draw();
    chooseTool(tools, "Annotate", "Annotate");
    const annotations = within(view.container.querySelector<HTMLElement>(".source-annotations")!);
    fireEvent.click(annotations.getByLabelText("Rectangle", { selector: "button" }));
    const annotationViewport = stage.getByLabelText(`Image viewer: ${read().source.name}`);
    await waitFor(() => expect(annotationViewport).toHaveAttribute("data-prepared", "true"), { container: annotationViewport });
    const annotationCanvas = within(annotationViewport).getByLabelText("Source image and bound annotations");
    fireEvent.pointerDown(annotationCanvas, { button: 0, clientX: 130, clientY: 140 });
    fireEvent.pointerMove(annotationCanvas, { button: 0, clientX: 310, clientY: 290 });
    fireEvent.pointerUp(annotationCanvas, { button: 0, clientX: 310, clientY: 290 });
    expect(annotations.getByRole("button", { name: "Save annotation" })).toBeEnabled();
    expect(read().selection).toEqual(scope);
  });

  it("preserves the expanded invalid draft and ordered duplicate steps across docking", async () => {
    const { source, bridge, view, viewport, canvas, send, read, dock, binding, finish } = await detachedPreprocessWorkbench();
    expect(binding()).toMatchObject({ kind: "preprocess", sourceId: source.id, sourceSha256: source.sha256 });
    expect(view.container.querySelector("#research-tools-pane")).toHaveAttribute("hidden");
    expect(screen.queryByRole("button", { name: "Add processing step" })).toBeNull();
    expect(within(viewport).getByLabelText("Source image and bound annotations")).toBe(canvas);

    send({ kind: "add", op: "subtract_constant" });
    const first = read().editor.rows[0].id;
    send({ kind: "draft", id: first, text: "5.5" });
    send({ kind: "clip", id: first, checked: true });
    send({ kind: "add", op: "subtract_constant" });
    const second = read().editor.rows[1].id;
    send({ kind: "draft", id: second, text: "12" });
    send({ kind: "draft", id: second, text: "12e-" });
    send({ kind: "move", id: second, delta: -1 });
    expect(read().editor.rows.map((row) => row.id)).toEqual([second, first]);
    send({ kind: "preview", revision: read().revision });
    expect(bridge.execute).not.toHaveBeenCalledWith("preview_recipe", expect.anything());
    dock();
    const invalid = screen.getByLabelText("Step 1 value");
    expect(invalid).toHaveValue("12e-");
    expect(invalid).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Preview recipe" })).toBeDisabled();
    fireEvent.keyDown(invalid, { key: "Escape" });
    expect(invalid).toHaveValue("12");

    fireEvent.click(screen.getByRole("button", { name: "Preview recipe" }));
    expect(bridge.execute).toHaveBeenCalledWith("preview_recipe", expect.objectContaining({
      source_id: source.id, recipe: expect.objectContaining({ steps: [
        { op: "subtract_constant", value: 12 },
        { op: "subtract_constant", value: 5.5, clip_negative: true },
      ] }),
    }));
    await finish("data:image/png;base64,docked");
  });

  it("draws the crop on the main canvas and keeps its exact preview there across docking", async () => {
    const { source, bridge, viewport, canvas, send, read, dock, finish } = await detachedPreprocessWorkbench();
    const beforeDraw = read();
    send({ kind: "draw", revision: beforeDraw.revision });
    expect(screen.getByText("Draw a rectangle. Esc cancels.")).toBeVisible();
    fireEvent.pointerDown(canvas, { button: 0, clientX: 130, clientY: 140 });
    fireEvent.pointerMove(canvas, { button: 0, clientX: 310, clientY: 290 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 310, clientY: 290 });
    const crop = read();
    expect(crop.drawing).toBe(false);
    expect(crop.selection.width).toBeLessThan(beforeDraw.selection.width);
    expect(crop.selection.height).toBeLessThan(beforeDraw.selection.height);
    send({ kind: "preview", revision: beforeDraw.revision });
    expect(bridge.execute).not.toHaveBeenCalledWith("preview_recipe", expect.anything());
    send({ kind: "preview", revision: crop.revision });
    expect(bridge.execute).toHaveBeenCalledWith("preview_recipe", expect.objectContaining({
      source_id: source.id, selection: crop.selection,
    }));
    await finish("data:image/png;base64,previewA");
    await within(viewport).findByText(/^Preview,/);
    expect(JSON.stringify(read())).not.toContain("previewA");
    dock();
    expect(within(viewport).getByText(/^Preview,/)).toBeVisible();
  });

  it.each([undefined, "unavailable"] as const)("retires detached Preprocess and drops late work after a source change (%s)", async (closeReason) => {
    const { otherSource, bridge, native, view, send, read, binding, finish } = await detachedPreprocessWorkbench();
    vi.mocked(native.revoke).mockResolvedValueOnce(closeReason);
    send({ kind: "add", op: "subtract_constant" });
    const row = read().editor.rows[0].id;
    send({ kind: "draft", id: row, text: "12" });
    const { revision } = read();
    send({ kind: "preview", revision });
    fireEvent.click(view.container.querySelector<HTMLButtonElement>(`button[data-source-id="${otherSource.id}"]`)!);
    await waitFor(() => expect(native.revoke).toHaveBeenLastCalledWith(binding()));
    send({ kind: "draft", id: row, text: "99" });
    send({ kind: "preview", revision });
    await finish("data:image/png;base64,lateA");
    const secondViewport = screen.getByLabelText(`Image viewer: ${otherSource.name}`);
    await waitFor(() => expect(secondViewport).toHaveAttribute("data-prepared", "true"));
    expect(within(secondViewport).queryByText(/^Preview,/)).toBeNull();
    expect(screen.getByLabelText("Step 1 value")).toHaveValue("12");
    expect(screen.queryByText(/Preprocess was interrupted/)).toBeNull();
    expect(screen.getByRole("button", { name: "Preview recipe" })).toBeEnabled();
    expect(vi.mocked(bridge.execute).mock.calls.filter(([operation]) => operation === "preview_recipe")).toHaveLength(1);
  });
  it.each([false, true])("persists the exact example display through the existing source-view API (saved=%s)", async (saved) => {
    const source = { ...snapshot.sources[0], sha256: FIRST_STUDY_SOURCE_SHA256,
      metadata: { ...snapshot.sources[0].metadata, dimensions: { x: 256, y: 256, z: 1, t: 1, c: 1 },
        levels: [{ index: 0, dimensions: { x: 256, y: 256, z: 1, t: 1, c: 1 } }], channel_names: ["Authored intensity"] } };
    const practice: ResearchSnapshot = { ...snapshot, sources: [source], results: [], project: {
      title: "Practice", first_study: { example_id: "synthetic-shapes-v1", source_id: source.id, source_sha256: source.sha256 },
    } };
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(practice) });
    const original = bridge.execute;
    const initial = { channel: 0, low: 0, high: 65535, gamma: 1, color: "#ffffff", opacity: 1, visible: true };
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_defaults") return { source_id: source.id, source_sha256: source.sha256, channels: [initial], basis: "Native dtype range" };
      if (operation === "source_view") return { source_id: source.id, source_sha256: source.sha256, revision: 0,
        state: saved ? { interpretation: "auto", channels: [{ ...initial, low: 7, high: 125 }], projection: "plane",
          selection: { level: 0, t: 0, c: 0, z: 0, x: 0, y: 0, width: 256, height: 256 }, camera: null, rgb_mapping: null } : null };
      return original(operation, request, options);
    });
    const { container } = await act(async () => render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />));
    const display = within(container.querySelector<HTMLElement>(".source-display-local")!);
    expect(display.getByLabelText("Channel 1 high")).toHaveValue(saved ? "125" : "200");
    expect(display.getByLabelText("Channel 1 low")).toHaveValue(saved ? "7" : "0");
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("save_source_view", expect.objectContaining({
      source_id: source.id, source_sha256: source.sha256, state: expect.objectContaining({
        channels: [{ ...initial, low: saved ? 7 : 0, high: saved ? 125 : 200 }],
      }),
    })));
    expect(bridge.execute).not.toHaveBeenCalledWith("run_recipe", expect.anything());
    expect(practice.results).toEqual([]);
    expect(initial.high).toBe(65535);
  });
  it("undoes Auto as one display change, preserving manual gamma and rejecting late ranges or errors", async () => {
    const bridge = api();
    const original = bridge.execute;
    const response = (z: number) => ({
      source_id: snapshot.sources[0].id, source_sha256: snapshot.sources[0].sha256,
      basis: { mode: "auto", viewport_dependent: false, t: 0, z },
      channels: [{ channel: 1, low: 30, high: 150 }, { channel: 0, low: 25, high: 205 }],
    });
    let wait: Promise<unknown> | null = null;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_defaults" && request.auto) return wait ?? response(Number(request.z));
      return original(operation, request, options);
    });
    const { container } = await act(async () => render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />));
    const display = within(container.querySelector<HTMLElement>(".source-display-local")!);
    const number = (name: string, value: string) => {
      const input = display.getByLabelText(name);
      fireEvent.change(input, { target: { value } }); fireEvent.blur(input);
    };
    const auto = async () => {
      const button = display.getByRole("button", { name: "Auto" });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
    };
    number("Channel 1 low", "9.375");
    await auto();
    const undo = await display.findByRole("button", { name: "Undo Auto" });
    expect(display.getByLabelText("Channel 1 low")).toHaveValue("25");
    expect(display.getByLabelText("Channel 2 high")).toHaveValue("150");
    // A second Auto on an already fitted channel cannot erase the last undo.
    const rangeButton = display.getAllByRole("button", { name: "Auto range", hidden: true })[0];
    await waitFor(() => expect(rangeButton).toBeEnabled());
    await act(async () => { fireEvent.click(rangeButton); });
    expect(display.getByRole("button", { name: "Undo Auto" })).toBe(undo);
    number("Channel 1 gamma", "1.753");
    fireEvent.click(undo);
    expect(display.getByLabelText("Channel 1 low")).toHaveValue("9.375");
    expect(display.getByLabelText("Channel 2 high")).toHaveValue("255");
    expect(display.getByLabelText("Channel 1 gamma")).toHaveValue("1.753");

    const plane = display.getByLabelText("Z plane") as HTMLInputElement;
    const z = Number(plane.value);
    let finish!: (value: unknown) => void;
    wait = new Promise(resolve => { finish = resolve; });
    await auto();
    fireEvent.change(plane, { target: { value: String((z + 1) % 3) } });
    fireEvent.change(plane, { target: { value: String(z) } });
    await act(async () => finish(response(z)));
    expect(display.getByLabelText("Channel 1 low")).toHaveValue("9.375");
    let fail!: (error: Error) => void;
    wait = new Promise((_, reject) => { fail = reject; });
    await auto();
    number("Channel 1 low", "13");
    await act(async () => fail(new Error("Expired Auto request")));
    expect(screen.queryByText(/Expired Auto request/)).toBeNull();
    expect(display.getByLabelText("Channel 1 low")).toHaveValue("13");
    expect(display.queryByRole("button", { name: "Undo Auto" })).toBeNull();
    expect(bridge.execute).not.toHaveBeenCalledWith("run_recipe", expect.anything());
  });
  it("uses the source-bound tile operation and keeps display changes out of recipes", async () => {
    const bridge = api();
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith(
        "viewer_tile",
        expect.objectContaining({ source_id: "a".repeat(32) }),
        expect.objectContaining({ viewer_lane: expect.stringMatching(/^image-viewport-/) }),
      ),
    );
    fireEvent.change(screen.getByLabelText("Channel 1 low"), {
      target: { value: "7" },
    });
    expect(bridge.execute).not.toHaveBeenCalledWith(
      "recipe",
      expect.anything(),
    );
  });
  it("keeps Z navigation available while annotating and requests the selected native plane", async () => {
    const bridge = api();
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findAllByText("Specimen");
    fireEvent.click(screen.getByRole("button", { name: "Annotate" }));
    fireEvent.click(screen.getByRole("button", { name: "Point" }));
    const slider = screen.getByLabelText("Z plane");
    expect(slider).toBeVisible();
    fireEvent.change(slider, { target: { value: "2" } });
    expect(slider).toHaveValue("2");
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_tile",
      expect.objectContaining({ overview: true, z: 2, t: 0 }), expect.anything()));
    expect(screen.getByRole("button", { name: "Save annotation" })).toBeDisabled();
  });
  it("discards an older tile response after a newer selection request", async () => {
    let first!: (value: unknown) => void;
    let calls = 0;
    const bridge = api({
      execute: vi.fn((operation: string, request: Record<string, unknown>) => {
        if (operation !== "view") return Promise.resolve({});
        calls += 1;
        return calls === 1
          ? new Promise((resolve) => {
              first = resolve;
            })
          : Promise.resolve({ image: "data:image/png;base64,new" });
      }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(1));
    fireEvent.change(screen.getByLabelText("Z plane"), { target: { value: "2" } });
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
    first({ image: "data:image/png;base64,old" });
    await waitFor(() => expect(canvasContext.drawImage.mock.calls.flat().some(
      (value) => value?.src?.startsWith?.("data:image/png;base64,new"),
    )).toBe(true));
    expect(canvasContext.drawImage.mock.calls.flat().some(
      (value) => value?.src?.startsWith?.("data:image/png;base64,old"),
    )).toBe(false);
  });
  it("saves explicit sample metadata and displays linked result measurements", async () => {
    const bridge = api();
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await screen.findAllByText("Specimen");
    await openTool("Results", "Info");
    expect(screen.getByLabelText("condition")).toBeVisible();
    fireEvent.change(screen.getByLabelText("condition"), {
      target: { value: "Drug" },
    });
    fireEvent.click(screen.getByText("Save metadata"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith(
        "sample",
        expect.objectContaining({
          data: expect.objectContaining({
            condition: "Drug",
            study: "Test study",
          }),
        }),
      ),
    );
    await selectHistoryResult();
    await openTool("Analyze", "Analyze");
    await waitFor(() => expect(screen.getByText("22")).toBeVisible());
  });
  it.each(["Details", "Export"])("refreshes exact review state in %s, blocks duplicate review writes and gates export", async section => {
    const reviewed = structuredClone(snapshot);
    reviewed.results[0].review = { disposition: "reviewed" };
    let current = snapshot;
    let finishReview!: () => void;
    const fetchSnapshot = vi.fn(() => Promise.resolve(current));
    const reviewResult = vi.fn(
      () => new Promise<void>((resolve) => {
        finishReview = () => {
          current = reviewed;
          resolve();
        };
      }),
    );
    const bridge = api({ getSnapshot: fetchSnapshot, reviewResult });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Results", "Info");

    const info = within((await screen.findByRole("heading", { name: "Details & export", level: 2 })).parentElement!);
    const sections = within(info.getByRole("group", { name: "Result sections" }));
    expect(info.getByText("Unreviewed")).toBeVisible();
    fireEvent.click(sections.getByRole("button", { name: "Export" }));
    const exportRevision = info.getByRole("button", { name: "Export result" });
    expect(exportRevision).toBeDisabled();
    if (section === "Details") fireEvent.click(sections.getByRole("button", { name: "Details" }));
    const markReviewed = info.getByRole("button", { name: "Mark reviewed" });
    fireEvent.click(markReviewed);
    fireEvent.click(markReviewed);
    expect(reviewResult).toHaveBeenCalledOnce();
    expect(markReviewed).toBeDisabled();
    expect(info.getByText("Saving review…")).toBeVisible();

    await act(async () => { finishReview(); });
    await waitFor(() => expect(info.getByText("Reviewed", { selector: '[role="status"]' })).toBeVisible());
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    if (section === "Details") {
      expect(markReviewed).toBeDisabled();
      fireEvent.click(sections.getByRole("button", { name: "Export" }));
    } else {
      expect(markReviewed).not.toBeInTheDocument();
      expect(bridge.exportResult).not.toHaveBeenCalled();
    }
    expect(info.getByRole("button", { name: "Export result" })).toBeEnabled();
  });
  it("keeps primary segmentation controls before collapsed comparison and label import", async () => {
    const active = structuredClone(snapshot);
    active.sources[0].source_kind = "native";
    active.sources[0].metadata.dimensions!.z = 1;
    active.sources[0].metadata.levels![0].dimensions.z = 1;
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active) });
    const widthKey = "loci.inspector-width.v1";
    const previousWidth = localStorage.getItem(widthKey);
    localStorage.setItem(widthKey, "300");
    try { render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />); }
    finally {
      if (previousWidth === null) localStorage.removeItem(widthKey);
      else localStorage.setItem(widthKey, previousWidth);
    }
    expect(await screen.findByRole("main", { name: "Research workspace" })).toHaveStyle("--research-inspector-width: 300px");
    await openTool("Analyze", "Analyze");
    const model = screen.getByRole("combobox", { name: "Segmentation model" });
    const run = screen.getByRole("button", { name: "Run recipe" });
    const comparison = screen.getByText("Compare settings on regions", { selector: "summary" });
    const labels = screen.getByText("Import existing labels", { selector: "summary" });
    const comparisonDisclosure = comparison.closest("details")!;
    const labelsDisclosure = labels.closest("details")!;
    const setting = screen.getByLabelText("Setting 1 threshold");
    expect(model).toBeVisible();
    expect(run).toBeVisible();
    expect(model.compareDocumentPosition(run) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(run.compareDocumentPosition(comparison) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(comparison.compareDocumentPosition(labels) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(comparisonDisclosure).not.toHaveAttribute("open");
    expect(labelsDisclosure).not.toHaveAttribute("open");
    expect(setting).not.toBeVisible();
    run.focus();
    expect(run).toHaveFocus();
    comparison.focus();
    expect(comparison).toHaveFocus();
    fireEvent.click(comparison);
    expect(comparisonDisclosure).toHaveAttribute("open");
    expect(setting).toBeVisible();
    expect(labelsDisclosure).not.toHaveAttribute("open");
    // Disclosure toggles preserve the optional workflow's numeric state.
    fireEvent.change(setting, { target: { value: "17" } });
    fireEvent.click(comparison);
    expect(setting).not.toBeVisible();
    fireEvent.click(comparison);
    expect(setting).toHaveValue("17");
    labels.focus();
    expect(labels).toHaveFocus();
    fireEvent.click(labels);
    expect(labelsDisclosure).toHaveAttribute("open");
    expect(model).toHaveValue("classical");
    expect(screen.getByRole("textbox", { name: "Threshold" })).toHaveValue("0");
    expect(bridge.execute).not.toHaveBeenCalledWith("run_recipe", expect.anything());
    expect(bridge.execute).not.toHaveBeenCalledWith("exploration_preview", expect.anything());
  });

  it.each([true, false])("selects Adaptive raw input independently of display with source-bound declaration names (%s)", async (matchingDeclaration) => {
    const active = structuredClone(snapshot);
    active.sources[0].source_kind = "native";
    active.sources[0].metadata.dimensions!.z = 1;
    active.sources[0].metadata.levels![0].dimensions.z = 1;
    active.sources[0].metadata.channel_names = ["Stored GFP", "Stored DNA"];
    active.channels = [{ id: active.sources[0].id, revision: 1, data: {
      source_sha256: matchingDeclaration ? active.sources[0].sha256 : "0".repeat(64), original_names: ["Stored GFP", "Stored DNA"],
      channels: ["Declared GFP", "Declared DNA"].map((name, index) => ({ index, name, marker: "", fluorophore: "", declaration: "Recorded acquisition" })),
    } }];
    const settings = { image_mode: "fluorescence", polarity: "bright", expected_diameter_px: 34, min_area_px: 80,
      sensitivity: 0, smoothing_px: 1.2, split_touching: true, exclude_border: false };
    const native = { listProfiles: vi.fn().mockResolvedValue([{ id: "loci-classical", backendKind: "classical",
      recommendedSettings: settings, settingsContract: [], validation: { summary: "Deterministic fixture" } }]) };
    const previous = Object.getOwnPropertyDescriptor(window, "loci");
    Object.defineProperty(window, "loci", { configurable: true, value: native });
    try {
      const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active) });
      const original = bridge.execute;
      bridge.execute = vi.fn(async (operation, request, options) => operation === "classical_run"
        ? { result: { ...active.results[0], kind: "adaptive-segmentation" } } : original(operation, request, options));
      const { container } = await act(async () => render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />));
      await openTool("Analyze", "Analyze");
      const inspector = within(container.querySelector<HTMLElement>(".research-inspector")!);
      const selectModel = inspector.getByLabelText("Segmentation model", { selector: "select" });
      await act(async () => { fireEvent.change(selectModel, { target: { value: "adaptive" } }); });
      const panel = container.querySelector<HTMLElement>(".adaptive-panel")!;
      const adaptive = within(panel);
      const input = adaptive.getByRole("combobox", { name: "Segmentation input" });
      expect(input).toBeEnabled();
      expect(within(input).getAllByRole("option").map((option) => option.textContent?.trim())).toEqual(
        matchingDeclaration ? ["1: Declared GFP", "2: Declared DNA"] : ["1: Stored GFP", "2: Stored DNA"]);
      const display = within(container.querySelector<HTMLElement>(".compact-channel-controls")!);
      const solo = (name: string) => {
        fireEvent.click(display.getByLabelText(`Adjust ${name} display`, { selector: "button" }));
        const settings = within(display.getByRole("group", { name: `${name} display settings` }));
        fireEvent.click(settings.getByRole("button", { name: "Solo" }));
      };
      solo("Stored DNA");
      expect(input).toHaveValue("0");
      input.focus(); expect(input).toHaveFocus();
      fireEvent.change(input, { target: { value: "1" } });
      expect(input).toHaveValue("1");
      solo("Stored GFP");
      expect(input).toHaveValue("1");
      const segment = adaptive.getByRole("button", { name: "Segment image" });
      await waitFor(() => expect(segment).toBeEnabled(), { container: panel });
      await act(async () => { fireEvent.click(segment); });
      expect(bridge.execute).toHaveBeenCalledWith("classical_run", expect.objectContaining({
        source_id: active.sources[0].id, selection: expect.objectContaining({ c: 1, z: 0, t: 0 }),
        settings, measurement_channels: [1], profile_id: "loci-classical",
      }));
    } finally {
      if (previous) Object.defineProperty(window, "loci", previous);
      else Reflect.deleteProperty(window, "loci");
    }
  });

  it("shows one raw input for a single channel and names the remote destination before sending", async () => {
    const active = structuredClone(snapshot);
    const metadata = active.sources[0].metadata;
    metadata.dimensions!.c = metadata.levels![0].dimensions.c = 1;
    metadata.channel_names = ["Nuclear signal"];
    active.project.project_id = "e".repeat(32);
    active.operations.remote_analysis_plan = { mutates: false, summary: "Plan analysis" };
    const target = { alias: "campus", revision: 1, runtime_ready: true, readiness_checked_at: "2026-12-01T00:00:00Z",
      resources: { cpus: 1, memory_mb: 4096, gpus: 0, wall_minutes: 5 } };
    const bridge = api({ getSnapshot: async () => active, execute: vi.fn(async operation => {
      if (operation === "remote_profile_list") return { profiles: [target] };
      if (operation === "remote_run_list") return { runs: [] };
      return {};
    }) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    const fixed = screen.getByRole("group", { name: "Raw measurement channels" });
    expect(fixed).toHaveTextContent("Input & raw measurements");
    expect(fixed.querySelector('[data-channel="0"]')).toHaveTextContent("Nuclear signal");
    expect(screen.queryByLabelText("Segmentation input")).toBeNull();
    expect(screen.getByRole("button", { name: "Run recipe" })).toBeEnabled();
    const destination = await screen.findByLabelText("Run on");
    fireEvent.change(destination, { target: { value: "campus" } });
    expect(screen.getByRole("button", { name: "Run on campus" })).toBeEnabled();
    expect(screen.getByText(/Run sends Specimen in full/)).toHaveTextContent("to campus");
    expect(bridge.execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
    fireEvent.change(destination, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Run recipe" })).toBeEnabled();
  });

  it.each([
    { names: ["DAPI", " Marker "], labels: ["1: DAPI", "2: Marker"] },
    { names: ["", "   "], labels: ["1: Channel 1", "2: Channel 2"] },
    { names: undefined, labels: ["1: Channel 1", "2: Channel 2"] },
  ])("labels classical measurement channels from recorded names or explicit fallbacks: $labels", async ({ names, labels }) => {
    const active = structuredClone(snapshot);
    active.sources[0].metadata.channel_names = names;
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    const channel = screen.getByRole("group", { name: "Raw measurement channels" });
    const inputs = within(channel).getAllByRole("checkbox");
    expect(inputs).toHaveLength(labels.length);
    inputs.forEach((input, index) => {
      expect(input).toHaveAccessibleName(labels[index]);
      expect(input).toHaveAttribute("value", String(index));
    });
    expect(inputs[0]).toBeChecked();
    expect(inputs[0]).toBeDisabled();
    const run = within(channel.closest<HTMLElement>(".research-panel")!).getByRole("button", { name: "Run recipe" });
    await waitFor(() => expect(run).toBeEnabled(), { container: run });
    fireEvent.click(inputs[1]);
    expect(inputs[0]).toBeChecked();
    fireEvent.click(inputs[0]);
    expect(inputs[0]).not.toBeChecked();
    expect(inputs[1]).toBeChecked();
    expect(inputs[1]).toBeDisabled();
    fireEvent.click(run);
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      source_id: active.sources[0].id, recipe: expect.objectContaining({ measurement_channels: [1] }),
    })));
  });

  it.each([false, true])("keeps segmentation, display and measurement channels independent with exact raw plane scope (range %s)", async (range) => {
    const active = structuredClone(snapshot);
    const dimensions = { x: 64, y: 48, z: 5, t: 3, c: 3 };
    active.sources[0].metadata.dimensions = dimensions;
    active.sources[0].metadata.levels = [{ index: 0, dimensions }];
    active.sources[0].metadata.channel_names = ["Recorded structural", "Recorded signal", " "];
    const selection = { level: 0, x: 5, y: 6, width: 20, height: 10, c: 0, z: 2, t: 1, ...(range ? { z_stop: 5 } : {}) };
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active) });
    const original = bridge.execute;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "source_view") return { source_id: active.sources[0].id, source_sha256: active.sources[0].sha256, revision: 0,
        state: { interpretation: "auto", projection: "plane", selection, camera: null, rgb_mapping: null,
          channels: [0, 1, 2].map((channel) => ({ channel, visible: true, color: "#ffffff", opacity: 1, low: 0, high: 255, gamma: 1 })) } };
      return original(operation, request, options);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const navigation = await screen.findByLabelText("Task groups", { selector: "nav" });
    chooseTool(navigation, "Analyze", "Analyze");
    const segmentation = await screen.findByLabelText("Segmentation input", { selector: "select" });
    const analysis = within(segmentation.closest<HTMLElement>(".research-panel")!);
    await waitFor(() => expect(segmentation).toBeEnabled());
    expect(within(segmentation).getAllByRole("option").map((option) => ({ text: option.textContent?.trim(), value: (option as HTMLOptionElement).value })))
      .toEqual([{ text: "1: Recorded structural", value: "0" }, { text: "2: Recorded signal", value: "1" }, { text: "3: Channel 3", value: "2" }]);
    const scopeDescription = range ? "Raw source channel, T 2, Z 3–5" : "Raw source channel, T 2, Z 3";
    expect(analysis.getByText(scopeDescription)).toBeVisible();
    expect(segmentation).toHaveAccessibleDescription(scopeDescription);
    fireEvent.change(segmentation, { target: { value: "1" } });
    fireEvent.click(screen.getByLabelText("Adjust Recorded structural display", { selector: "button" }));
    const display = within(screen.getByLabelText("Recorded structural display settings", { selector: '[role="group"]' }));
    fireEvent.click(display.getByRole("button", { name: "Solo" }));
    expect(segmentation).toHaveValue("1");
    fireEvent.click(analysis.getByRole("checkbox", { name: "3: Channel 3" }));
    expect(segmentation).toHaveValue("1");
    expect(display.getByRole("button", { name: "Restore" })).toHaveAttribute("aria-pressed", "true");
    await openTool("Results", "Study", "batch", navigation.parentElement!);
    const batch = within(screen.getByLabelText("Study workspace"));
    fireEvent.click(batch.getByText("Save recipe", { selector: "button" }));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("recipe", expect.objectContaining({
      source_id: active.sources[0].id, data: expect.objectContaining({ selection: { ...selection, c: 1 },
        recipe: expect.objectContaining({ measurement_channels: [0, 2] }) }),
    })));
    chooseTool(navigation, "Analyze", "Analyze");
    const restoredInput = screen.getByLabelText("Segmentation input", { selector: "select" });
    expect(restoredInput).toHaveValue("1");
    expect(screen.getByRole("checkbox", { name: "1: Recorded structural" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "3: Channel 3" })).toBeChecked();
    fireEvent.click(within(restoredInput.closest<HTMLElement>(".research-panel")!).getByText("Run recipe", { selector: "button" }));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      source_id: active.sources[0].id, selection: { ...selection, c: 1 }, recipe: expect.objectContaining({ measurement_channels: [0, 2] }),
    })));
  });

  it("blocks segmentation input and submission while busy or source display defaults are unresolved", async () => {
    const active = structuredClone(snapshot);
    const second = { ...active.sources[0], id: "7".repeat(32), sha256: "8".repeat(64), name: "Second scalar source" };
    active.sources.push(second);
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active) });
    const original = bridge.execute;
    let releaseDefaults!: () => void;
    let releaseRun!: () => void;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_defaults" && request.source_id === second.id) {
        await new Promise<void>((resolve) => { releaseDefaults = resolve; });
      }
      if (operation === "run_recipe") return new Promise((resolve) => { releaseRun = () => resolve({}); });
      return original(operation, request, options);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const navigation = await screen.findByLabelText("Task groups", { selector: "nav" });
    chooseTool(navigation, "Analyze", "Analyze");
    const inspector = within(navigation.closest<HTMLElement>(".research-inspector")!);
    const input = () => inspector.getByLabelText("Segmentation input", { selector: "select" });
    const runButton = (name = "Run recipe") => within(input().closest<HTMLElement>(".research-panel")!).getByText(name, { selector: "button" });
    await waitFor(() => expect(input()).toBeEnabled());
    fireEvent.change(input(), { target: { value: "1" } });
    fireEvent.click(runButton());
    expect(input()).toBeDisabled();
    expect(runButton("Running…")).toBeDisabled();
    await act(async () => releaseRun());
    await waitFor(() => expect(runButton()).toBeEnabled());
    fireEvent.click(document.querySelector<HTMLButtonElement>(`button[data-source-id="${second.id}"]`)!);
    await waitFor(() => expect(releaseDefaults).toBeDefined());
    expect(input()).toBeDisabled();
    expect(runButton()).toBeDisabled();
    fireEvent.change(input(), { target: { value: "1" } });
    fireEvent.click(runButton());
    expect(vi.mocked(bridge.execute).mock.calls.filter(([operation]) => operation === "run_recipe")).toHaveLength(1);
    await act(async () => releaseDefaults());
    await waitFor(() => expect(input()).toBeEnabled());
    expect(input()).toHaveValue("0");
    fireEvent.click(runButton());
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      source_id: second.id, selection: expect.objectContaining({ c: 0, z: 1, t: 0 }),
      recipe: expect.objectContaining({ measurement_channels: [0] }),
    })));
    await act(async () => releaseRun());
  });

  it("requires the same explicit RGB input for Preprocess and the classical recipe", async () => {
    const rgb = structuredClone(snapshot);
    rgb.sources[0].metadata.sample_semantics = "RGB";
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(rgb) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Process");
    const preview = screen.getByRole("button", { name: "Preview recipe" });
    expect(preview).toBeDisabled();
    expect(screen.queryByLabelText("Recipe input")).toBeNull();
    fireEvent.change(screen.getByLabelText("RGB preview input"), { target: { value: "rgb_intensity" } });
    await waitFor(() => expect(preview).toBeEnabled());
    fireEvent.click(preview);
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("preview_recipe", expect.objectContaining({
      recipe: expect.objectContaining({ input_transform: "rgb_intensity", measurement_channels: [], gates: [] }),
    })));
    await openTool("Analyze", "Analyze");
    expect(screen.getByLabelText("RGB analysis input")).toHaveValue("rgb_intensity");
    fireEvent.change(screen.getByLabelText("RGB analysis input"), { target: { value: "" } });
    await openTool("Analyze", "Process");
    expect(screen.getByRole("button", { name: "Preview recipe" })).toBeDisabled();
  });

  it("requires an explicit generic RGB intensity conversion without assuming histology", async () => {
    const rgb = structuredClone(snapshot);
    rgb.sources[0].metadata.sample_semantics = "RGB";
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(rgb) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    expect(screen.queryByLabelText("Stain basis")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Raw measurement channels" })).not.toBeInTheDocument();
    const input = screen.getByLabelText("RGB analysis input");
    const panel = within(input.closest<HTMLElement>(".research-panel")!);
    const run = panel.getByRole("button", { name: "Run recipe" });
    expect(run).toBeDisabled();
    expect(bridge.execute).not.toHaveBeenCalledWith("run_recipe", expect.anything());
    fireEvent.change(input, { target: { value: "rgb_intensity" } });
    expect(screen.queryByRole("group", { name: "Raw measurement channels" })).not.toBeInTheDocument();
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      source_id: rgb.sources[0].id,
      recipe: expect.objectContaining({ input_transform: "rgb_intensity", measurement_channels: [], gates: [], segmentation: expect.objectContaining({ threshold: 0.5 }) }),
    })));
  });

  it("cannot batch a previous intensity recipe as declared stains and retains the chosen basis on return", async () => {
    const rgb = structuredClone(snapshot);
    rgb.sources[0].metadata.sample_semantics = "RGB";
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(rgb) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    fireEvent.change(screen.getByLabelText("RGB analysis input"), { target: { value: "rgb_intensity" } });
    fireEvent.change(screen.getByLabelText("Segmentation model"), { target: { value: "stain" } });
    fireEvent.change(screen.getByLabelText("Stain basis"), { target: { value: "H-DAB" } });
    fireEvent.change(screen.getByLabelText("Stain component"), { target: { value: "1" } });
    await openTool("Results", "Study");
    const study = within(screen.getByRole("region", { name: "Study workspace" }));
    expect(study.getByText(/Declared stain separation uses/)).toBeVisible();
    for (const name of ["Save recipe", "Preview", "Run batch"]) {
      expect(study.queryByRole("button", { name })).toBeNull();
    }
    expect(study.getByRole("tab", { name: "Summary" })).toBeVisible();
    fireEvent.click(study.getByRole("button", { name: "Back to Analyze" }));
    expect(await screen.findByLabelText("Stain basis")).toHaveValue("H-DAB");
    expect(screen.getByLabelText("Stain component")).toHaveValue("1");
    expect(bridge.submitBatch).not.toHaveBeenCalled();
    expect(vi.mocked(bridge.execute).mock.calls.some(([name]) =>
      ["recipe", "preview_recipe", "run_recipe", "histology_run"].includes(name))).toBe(false);
  });

  it("uses the current source and crop for a saved batch recipe and discards a late preflight", async () => {
    const study = structuredClone(snapshot);
    const saved = { name: "Another crop", selection: { x: 900, y: 900, width: 12, height: 12, z: 0, t: 0, c: 0, level: 0 },
      recipe: { segmentation: { method: "components", threshold: 88, min_size: 10, exclude_border: false, polarity: "bright" },
        measurement_channels: [0], steps: [], gates: [], working_bytes: 512 * 1024 ** 2 } };
    study.recipes = [{ id: "stored", data: saved }];
    let resolve!: (value: unknown) => void;
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(study),
      execute: vi.fn(async operation => operation === "recipe_preflight" ? new Promise(done => { resolve = done; }) : {}) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    const picker = await screen.findByRole("combobox", { name: "Load saved recipe" });
    fireEvent.change(picker, { target: { value: "0" } });
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("recipe_preflight", {
      source_id: study.sources[0].id, recipe: saved.recipe,
      selection: { x: 0, y: 0, width: 64, height: 48, z: 1, t: 0, c: 0, level: 0 },
    }));
    await openTool("Analyze", "Analyze");
    fireEvent.change(screen.getByLabelText("Segmentation model"), { target: { value: "adaptive" } });
    await act(async () => resolve({ recipe: saved.recipe }));
    fireEvent.change(screen.getByLabelText("Segmentation model"), { target: { value: "classical" } });
    expect(screen.getByLabelText("Threshold")).toHaveValue("0");
    expect(bridge.submitBatch).not.toHaveBeenCalled();
  });

  it("sends a declared RGB histology request and keeps preview non-adopted", async () => {
    const rgb = structuredClone(snapshot);
    rgb.sources[0].metadata.sample_semantics = "RGB";
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(rgb),
      execute: vi.fn((operation: string) =>
        operation === "view"
          ? Promise.resolve({ image: "data:image/png;base64,view" })
          : operation === "histology_preview"
            ? Promise.resolve({
                image: "data:image/png;base64,stain",
                measurements: [],
              })
            : Promise.resolve({}),
      ),
    });
    const original = bridge.execute;
    let releaseDefaults!: () => void;
    const defaults = new Promise<void>((resolve) => { releaseDefaults = resolve; });
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_defaults") await defaults;
      return original(operation, request, options);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    fireEvent.change(screen.getByLabelText("Segmentation model"), { target: { value: "stain" } });
    expect(
      screen.getByText("Stain minimum object area (pixel²)"),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("Stain basis"), {
      target: { value: "H-DAB" },
    });
    fireEvent.change(screen.getByLabelText("Stain component"), {
      target: { value: "1" },
    });
    expect(screen.queryByLabelText("Threshold")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Stain-coordinate threshold")).toHaveValue(
      "0.15",
    );
    fireEvent.change(screen.getByLabelText("Stain-coordinate threshold"), {
      target: { value: "0.27" },
    });
    fireEvent.change(screen.getByLabelText("Stain minimum object size"), {
      target: { value: "4" },
    });
    const preview = screen.getByText("Preview declared stain", { selector: "button" });
    expect(preview).toBeDisabled();
    fireEvent.click(preview);
    expect(bridge.execute).not.toHaveBeenCalledWith("histology_preview", expect.anything());
    await act(async () => { releaseDefaults(); });
    expect(preview).toBeEnabled();
    await act(async () => { fireEvent.click(preview); });
    expect(bridge.execute).toHaveBeenCalledWith(
      "histology_preview",
      expect.objectContaining({
        basis: "H-DAB",
        component: 1,
        steps: [],
        segmentation: expect.objectContaining({
          method: "components",
          threshold: 0.27,
          min_size: 4,
        }),
        gates: [],
      }),
    );
    expect(bridge.execute).not.toHaveBeenCalledWith(
      "histology_run",
      expect.anything(),
    );
  });
  it("labels calibrated RGB stain minimum size as physical area", async () => {
    const rgb = structuredClone(snapshot);
    rgb.sources[0].metadata.sample_semantics = "RGB";
    rgb.sources[0].metadata.physical_calibration = {
      unit: "um",
      spacing: [0.5, 0.5],
    };
    render(
      <ResearchWorkbench
        api={api({ getSnapshot: vi.fn().mockResolvedValue(rgb) })}
        onBack={vi.fn()}
      />,
    );
    await openTool("Analyze", "Analyze");
    fireEvent.change(screen.getByLabelText("Segmentation model"), { target: { value: "stain" } });
    expect(screen.getByText("Stain minimum object area (um²)")).toBeVisible();
    expect(screen.getByLabelText("Stain minimum object size")).toHaveValue("10");
  });
  it("sends only the explicit stain-coordinate rule with its retained control", async () => {
    const rgb = structuredClone(snapshot);
    rgb.sources[0].metadata.sample_semantics = "RGB";
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(rgb),
      execute: vi.fn((operation: string) =>
        operation === "view"
          ? Promise.resolve({ image: "data:image/png;base64,view" })
          : operation === "histology_preview"
            ? Promise.resolve({ image: "data:image/png;base64,stain", measurements: [] })
            : Promise.resolve({}),
      ),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    fireEvent.change(screen.getByLabelText("Segmentation model"), { target: { value: "stain" } });
    const preview = screen.getByRole("button", { name: /^Preview declared stain$/ });
    await waitFor(() => expect(preview).toBeEnabled());
    fireEvent.click(screen.getByLabelText("Enable stain measurement rule"));
    expect(preview).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Stain rule name"), {
      target: { value: "Declared-positive" },
    });
    fireEvent.change(screen.getByLabelText("Stain rule channel"), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText("Stain rule statistic"), {
      target: { value: "max" },
    });
    fireEvent.change(screen.getByLabelText("Stain rule threshold"), {
      target: { value: "0.42" },
    });
    fireEvent.change(screen.getByLabelText("Stain rule control or evidence"), {
      target: { value: "Threshold from the declared control section" },
    });
    fireEvent.change(screen.getByLabelText("Stain basis"), {
      target: { value: "H-DAB" },
    });
    expect(screen.getByLabelText("Stain rule channel")).toHaveDisplayValue("DAB basis");
    expect(screen.getByLabelText("Stain rule control or evidence")).toHaveValue(
      "Threshold from the declared control section",
    );
    expect(preview).toBeEnabled();
    await act(async () => { fireEvent.click(preview); });
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith(
      "histology_preview",
      expect.objectContaining({
        basis: "H-DAB",
        gates: [{
          name: "Declared-positive",
          channel: "DAB-basis",
          statistic: "max",
          threshold: 0.42,
          control: "Threshold from the declared control section",
        }],
      }),
    ));
    expect(screen.getByText("Maximum stain coordinate > threshold", { exact: true })).toBeVisible();
  });
  it("binds model adoption to the returned exact preview", async () => {
    const model = {
      model_id: "e".repeat(32),
      package: {
        id: "synthetic",
        version: "1",
        input: { channels: [{ name: "declared-fluorescence-intensity", source_index: 0 }] },
      },
      technical_compatibility: "reference-qualified",
      reference_qualification: { compatible: true, package_sha256: "9".repeat(64) },
      scientific_validation: { status: "unvalidated" },
      usage_rights: {},
    };
    const bridge = api({
      execute: vi.fn((operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({ image: "data:image/png;base64,view" });
        if (operation === "model_list")
          return Promise.resolve({ models: [model] });
        if (operation === "model_preview")
          return Promise.resolve({
            preview: { id: "f".repeat(32), preview_sha256: "1".repeat(64) },
            overlay_png: "data:image/png;base64,overlay",
          });
        return Promise.resolve({});
      }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Model");
    fireEvent.change(await screen.findByLabelText("Model package"), {
      target: { value: model.model_id },
    });
    expect(screen.getByText("Reference check passed.")).toBeVisible();
    const exactRecord = screen.getByText(JSON.stringify(model.reference_qualification));
    expect(exactRecord.closest("details")).not.toHaveAttribute("open");
    expect(exactRecord).not.toBeVisible();
    fireEvent.click(exactRecord.closest("details")!.querySelector("summary")!);
    expect(exactRecord).toBeVisible();
    fireEvent.click(screen.getByText("Preview model overlay"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith(
        "model_preview",
        expect.objectContaining({
          model_id: model.model_id,
          channel_mapping: [
            {
              model_input_index: 0,
              model_channel: "declared-fluorescence-intensity",
              source_channel: 0,
            },
          ],
          postprocessing: expect.objectContaining({ split_height: null }),
          working_bytes: 512 * 1024 ** 2,
        }),
      ),
    );
    await screen.findByText("Preview ready to save as a result.");
    fireEvent.click(screen.getByRole("button", { name: "Original image" }));
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(screen.getByText("Image info")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Draw & measure" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    fireEvent.click(await screen.findByText("Save preview as result"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith("model_run", {
        preview_id: "f".repeat(32),
        preview_sha256: "1".repeat(64),
      }),
    );
  });
  it("invalidates a pending model preview when a model setting changes", async () => {
    const model = {
      model_id: "e".repeat(32),
      package: {
        id: "synthetic",
        input: { channels: [{ name: "declared-fluorescence-intensity", source_index: 0 }] },
      },
    };
    const bridge = api({
      execute: vi.fn((operation: string) =>
        operation === "view"
          ? Promise.resolve({ image: "data:image/png;base64,view" })
          : operation === "model_list"
            ? Promise.resolve({ models: [model] })
            : operation === "model_preview"
              ? Promise.resolve({
                  preview: {
                    id: "f".repeat(32),
                    preview_sha256: "1".repeat(64),
                  },
                  overlay_png: "data:image/png;base64,overlay",
                })
              : Promise.resolve({}),
      ),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Model");
    fireEvent.change(await screen.findByLabelText("Model package"), {
      target: { value: model.model_id },
    });
    fireEvent.click(screen.getByText("Preview model overlay"));
    const pendingPreview = await screen.findByText("Preview ready to save as a result.");
    expect(pendingPreview).toBeVisible();
    expect(pendingPreview).toHaveAttribute("data-model-preview-id", "f".repeat(32));
    expect(pendingPreview).toHaveAttribute("data-model-preview-sha256", "1".repeat(64));
    fireEvent.change(screen.getByLabelText("Model threshold"), {
      target: { value: "0.7" },
    });
    await waitFor(() =>
      expect(screen.getByText("Save preview as result")).toBeDisabled(),
    );
  });
  it("submits exact folder batch IDs in working order with the selected recipe settings", async () => {
    const study = structuredClone(snapshot);
    const paths = ["FBS/Preview.tif", "SFM/Preview.tif", "FBS/Second.tif"];
    study.sources = paths.map((path, index) => ({ ...structuredClone(snapshot.sources[0]),
      id: String(index + 1).repeat(32), sha256: String(index + 4).repeat(64), name: path.split("/").at(-1)!,
      browser_location: { relative_path: path, root: null } }));
    study.results = [];
    const bridge = api({ getSnapshot: vi.fn(async () => study), execute: vi.fn(async () => ({ result: { id: "9".repeat(32) } })) });
    const { container } = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Analyze" }));
    fireEvent.change(await screen.findByLabelText("Recipe memory allowance"), { target: { value: String(2 * 1024 ** 3) } });
    fireEvent.change(screen.getByLabelText("Threshold"), { target: { value: "73" } });
    fireEvent.blur(screen.getByLabelText("Threshold"));
    await openTool("Results", "Study");
    fireEvent.click(screen.getByRole("checkbox", { name: "Include folder FBS in batch" }));
    expect(screen.getByRole("checkbox", { name: "Include SFM/Preview.tif in batch" })).not.toBeChecked();
    const selectedLeaves = container.querySelectorAll('button[data-source-id][aria-selected="true"]');
    expect([...selectedLeaves].map(leaf => leaf.getAttribute("data-source-id"))).toEqual([study.sources[0].id]);
    fireEvent.click(screen.getByRole("button", { name: "Run batch" }));
    await waitFor(() => expect(bridge.submitBatch).toHaveBeenCalledOnce());
    const tasks = vi.mocked(bridge.submitBatch!).mock.calls[0][0];
    expect(tasks.map(task => task.source)).toEqual([study.sources[0], study.sources[2]].map(({ id, sha256 }) => ({ id, sha256 })));
    expect(tasks.map(task => task.request.source_id)).toEqual([study.sources[0].id, study.sources[2].id]);
    for (const task of tasks) expect(task.request.recipe).toEqual(expect.objectContaining({
      working_bytes: 2 * 1024 ** 3, segmentation: expect.objectContaining({ threshold: 73 }),
    }));
    expect(tasks[0].request.recipe).toEqual(tasks[1].request.recipe);
    expect(tasks[0].request.selection).toEqual(tasks[1].request.selection);
    await waitFor(() => expect(bridge.runBatchJob).toHaveBeenCalledTimes(2));
  });

  it("shows a preview count beside its image after a previous run and clears it on edits or failure", async () => {
    const replies = [{ object_count: 0 }, { object_count: 1 }, {}, { object_count: 31 }];
    const study = structuredClone(snapshot);
    const prior: ResearchJob = {
      id: "9".repeat(32), operation: "run_recipe", request: { source_id: study.sources[0].id },
      request_key: "loci-batch:" + "8".repeat(32) + ":initial:00000",
      request_hash: "3".repeat(64), state: "succeeded", created_at: "2026-09-02T00:00:00Z",
      updated_at: "2026-09-02T00:01:00Z", progress: 1, cancel_requested: false, result_ids: [], error: null,
    };
    // A later failed attempt must not obscure a published result for the same request.
    study.jobs = [prior, { ...prior, id: "7".repeat(32), state: "failed", request_key: prior.request_key.replace("initial", "retry") }];
    const bridge = api({
      getSnapshot: vi.fn(async () => study),
      execute: vi.fn(async (operation: string) => {
        if (operation === "view") return { image: "data:image/png;base64,view" };
        if (operation === "preview_recipe") {
          if (replies.length) return replies.shift();
          throw new Error("This image is no longer available.");
        }
        return {};
      }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    const picker = within(screen.getByRole("group", { name: "Batch images" }));
    const button = picker.getByRole("button", { name: "Preview" });
    const preview = async () => {
      fireEvent.click(button);
      await waitFor(() => expect(button).toBeEnabled());
    };
    await preview();
    expect(picker.getByText("0 objects")).toBeVisible();
    expect(screen.getByText(/Specimen: succeeded/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry failed or cancelled" })).toBeNull();
    await preview();
    expect(picker.getByText("1 object")).toBeVisible();
    await preview();
    expect(picker.queryByText(/\d+ objects?/)).toBeNull();
    expect(picker.getByText("No count returned")).toBeVisible();
    await preview();
    expect(picker.getByText("31 objects")).toBeVisible();
    await openTool("Analyze", "Analyze");
    const threshold = screen.getByLabelText("Threshold");
    fireEvent.change(threshold, { target: { value: "73" } });
    fireEvent.blur(threshold);
    await openTool("Results", "Study");
    expect(picker.queryByText("31 objects")).toBeNull();
    expect(screen.getByText("Threshold 73")).toBeVisible();
    replies.push({ object_count: 3 });
    await preview();
    expect(picker.getByText("3 objects")).toBeVisible();
    await preview();
    expect(picker.queryByText("3 objects")).toBeNull();
    expect(bridge.submitBatch).not.toHaveBeenCalled();
  });
  it.each(["adaptive", "cellpose-sam-v2"])("preserves the %s profile through Batch and checks RGB compatibility", async family => {
    const active = structuredClone(snapshot);
    const rgb = { ...structuredClone(active.sources[0]), id: "7".repeat(32), sha256: "8".repeat(64), name: "Colour field" };
    rgb.metadata.sample_semantics = "RGB";
    active.sources.push(rgb);
    const adaptive = family === "adaptive";
    const key = adaptive ? "expected_diameter_px" : "diameter_px";
    const profile = { id: adaptive ? "loci-classical" : family, name: "Local profile", backendKind: adaptive ? "classical" : "cellpose",
      version: "1", recommendedSettings: { [key]: 34, device: "cpu" }, validation: { summary: "Fixture" },
      model: { artifactId: "cpsam_v2", sha256: "a".repeat(64) }, rights: { modelLicense: "fixture" },
      settingsContract: [{ key, label: "Expected diameter", section: "Instances", valueType: "number",
        help: "Approximate diameter.", minimum: 4, maximum: 1000, step: 1, choices: [] }] };
    const native = { listProfiles: vi.fn().mockResolvedValue([profile]),
      getCellposeStatus: vi.fn().mockResolvedValue({ profileId: family, ready: true, devices: { cpu: true },
        package: { requiredVersion: "4.2.1.1", installedVersion: "4.2.1.1" }, model: { ...profile.model, verified: true } }) };
    const previous = Object.getOwnPropertyDescriptor(window, "loci");
    Object.defineProperty(window, "loci", { configurable: true, value: native });
    try {
      const bridge = api({ getSnapshot: async () => active });
      render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
      await openTool("Analyze", "Analyze");
      fireEvent.change(screen.getByLabelText("Segmentation model"), { target: { value: family } });
      const diameter = await screen.findByLabelText("Expected diameter");
      fireEvent.change(diameter, { target: { value: "47" } });
      fireEvent.blur(diameter);
      if (!adaptive) fireEvent.change(screen.getByLabelText("Cellpose measurement channel"), { target: { value: "1" } });
      await openTool("Results", "Study");
      fireEvent.click(screen.getByRole("button", { name: "Edit in Analyze" }));
      expect(await screen.findByLabelText("Expected diameter")).toHaveValue("47");
      if (!adaptive) expect(screen.getByLabelText("Cellpose measurement channel")).toHaveValue("1");
      await openTool("Results", "Study");
      fireEvent.click(screen.getByRole("button", { name: "Select all batch images" }));
      const run = screen.getByRole("button", { name: "Run batch" });
      expect(run).toBeDisabled();
      expect(screen.getByText(/Run RGB and scalar images separately/)).toBeVisible();
      fireEvent.click(screen.getByLabelText("Include Colour field in batch"));
      expect(screen.getByText(adaptive ? "Measure C1" : "Measure C2")).toBeVisible();
      expect(run).toBeEnabled();
      fireEvent.click(run);
      await waitFor(() => expect(bridge.submitBatch).toHaveBeenCalledWith([
        expect.objectContaining({ request: expect.objectContaining({
          measurement_channels: adaptive ? [0] : [1], settings: expect.objectContaining({ [key]: 47 }),
        }) }),
      ]));
    } finally {
      if (previous) Object.defineProperty(window, "loci", previous);
      else Reflect.deleteProperty(window, "loci");
    }
  });

  it("blocks new batch settings until the incoming image has restored its channel and crop", async () => {
    const active = structuredClone(snapshot);
    const second = { ...active.sources[0], id: "7".repeat(32), sha256: "8".repeat(64), name: "Second scalar source" };
    active.sources.push(second);
    const bridge = api({ getSnapshot: async () => active });
    const original = bridge.execute;
    let release!: () => void;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_defaults" && request.source_id === second.id) {
        await new Promise<void>(resolve => { release = resolve; });
      }
      return original(operation, request, options);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    const run = screen.getByRole("button", { name: "Run batch" });
    fireEvent.click(screen.getByLabelText("Include Specimen in batch"));
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(document.querySelector<HTMLButtonElement>(`button[data-source-id="${second.id}"]`)!);
    await waitFor(() => expect(release).toBeDefined());
    try {
      expect(run).toBeDisabled();
      expect(screen.getByRole("button", { name: "Save recipe" })).toBeDisabled();
      for (const preview of screen.getAllByRole("button", { name: "Preview" })) expect(preview).toBeDisabled();
      fireEvent.click(run);
      expect(bridge.submitBatch).not.toHaveBeenCalled();
    } finally { await act(async () => release()); }
    await waitFor(() => expect(run).toBeEnabled());
  });

  it("recovers a stopped image batch after a later success and leaves workflow jobs in Workflow", async () => {
    const active = structuredClone(snapshot);
    const initial = "8".repeat(32);
    const job: ResearchJob = {
      id: "9".repeat(32), operation: "run_recipe", request: { source_id: active.sources[0].id },
      request_key: `loci-batch:${initial}:initial:00000`, request_hash: "3".repeat(64), state: "queued",
      created_at: "2026-09-02T00:00:00Z", updated_at: "2026-09-02T00:01:00Z", progress: 0,
      cancel_requested: false, result_ids: [], error: null,
    };
    const recent = "a".repeat(32), workflow = "c".repeat(32);
    active.jobs = [job, { ...job, state: "succeeded", id: "b".repeat(32), request_key: job.request_key.replace(initial, recent) },
      { ...job, id: "d".repeat(32), request_key: job.request_key.replace(initial, workflow), operation: "workflow_run" }];
    const resumeBatch = vi.fn(async () => ({ batch_id: initial, jobs: [job] }));
    const runBatchJob = vi.fn(async () => ({ job: { ...job, state: "succeeded" } }));
    const bridge = api({ getSnapshot: async () => active, resumeBatch, runBatchJob });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    const history = screen.getByRole("combobox", { name: "Batch history" });
    expect(history).toHaveValue(recent);
    expect(within(history).getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Resume batch" })).toBeNull();
    fireEvent.change(history, { target: { value: initial } });
    fireEvent.click(screen.getByRole("button", { name: "Resume batch" }));
    await waitFor(() => expect(runBatchJob).toHaveBeenCalledWith(initial, job.id));
    expect(resumeBatch).toHaveBeenCalledWith(initial);
    expect(bridge.submitBatch).not.toHaveBeenCalled();
  });

  it("keeps the selected threshold rule and raw channels on compatible fields", async () => {
    const study = structuredClone(snapshot);
    const recipe = { segmentation: { threshold: "otsu" }, measurement_channels: [1], steps: [], gates: [], working_bytes: 512 * 1024 ** 2 };
    study.recipes = [{ id: "stored", data: { name: "Otsu C2", recipe } }];
    const next = { ...study.sources[0], id: "7".repeat(32), sha256: "8".repeat(64), name: "Other field" };
    study.sources.push(next);
    const bridge = api({ getSnapshot: async () => study,
      execute: vi.fn(async operation => operation === "recipe_preflight" ? { recipe } : {}) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    fireEvent.change(screen.getByLabelText("Load saved recipe"), { target: { value: "0" } });
    await screen.findByDisplayValue("Otsu C2");
    fireEvent.click(within(screen.getByLabelText("Study workspace")).getByRole("button", { name: "Edit in Analyze" }));
    const automatic = await screen.findByLabelText("Otsu threshold", { selector: "button" });
    expect(automatic).toBeVisible();
    expect(automatic).toBeEnabled();
    expect(automatic).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByDisplayValue("NaN")).toBeNull();
    expect(screen.getByLabelText("Segmentation method")).toHaveValue("components");
    fireEvent.click(automatic);
    fireEvent.change(screen.getByLabelText("Threshold"), { target: { value: "72.5" } });
    fireEvent.click(automatic);
    fireEvent.click(automatic);
    expect(screen.getByLabelText("Threshold")).toHaveValue("72.5");
    fireEvent.click(automatic);
    await openTool("Results", "Study");
    fireEvent.click(document.querySelector<HTMLButtonElement>(`button[data-source-id="${next.id}"]`)!);
    expect(await screen.findByText("Threshold Otsu")).toBeVisible();
    expect(screen.getByText("Measure C2")).toBeVisible();
    expect(screen.queryByDisplayValue("Otsu C2")).toBeNull();
    fireEvent.click(screen.getByLabelText("Include Other field in batch"));
    const run = within(screen.getByLabelText("Study workspace")).getByRole("button", { name: "Run batch" });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    await waitFor(() => expect(bridge.submitBatch).toHaveBeenCalledWith([
      expect.objectContaining({ request: expect.objectContaining({ source_id: next.id, recipe }) }),
    ]));
  });

  it("opens a processing-only saved recipe without turning it into segmentation or reporting a zero count", async () => {
    const study = structuredClone(snapshot);
    const recipe = { segmentation: null, measurement_channels: [0], steps: [{ op: "gaussian", sigma: 0.5 }], gates: [], working_bytes: 512 * 1024 ** 2 };
    study.recipes = [{ id: "stored", data: { name: "Smooth only", recipe } }];
    const bridge = api({ getSnapshot: async () => study,
      execute: vi.fn(async operation => operation === "recipe_preflight" ? { recipe } : {}) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    fireEvent.change(screen.getByLabelText("Load saved recipe"), { target: { value: "0" } });
    await screen.findByDisplayValue("Smooth only");
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit in Analyze" }));
    expect(await screen.findByRole("button", { name: "Add segmentation" })).toBeVisible();
    expect(screen.queryByLabelText("Threshold")).toBeNull();
    await openTool("Results", "Study");
    fireEvent.click(screen.getByLabelText("Include Specimen in batch"));
    fireEvent.click(screen.getByRole("button", { name: "Run batch" }));
    await waitFor(() => expect(bridge.submitBatch).toHaveBeenCalledWith([
      expect.objectContaining({ request: expect.objectContaining({ recipe }) }),
    ]));
  });

  it("opens the exact batch result on a different image and omits results bound to another field", async () => {
    const other = { ...snapshot.sources[0], id: "7".repeat(32), sha256: "8".repeat(64), name: "Second field" };
    const target = { ...snapshot.results[0], id: "1".repeat(32), revision_hash: "2".repeat(64),
      source_id: other.id, source_sha256: other.sha256, object_count: 122 };
    const completed: ResearchJob = {
      id: "9".repeat(32), operation: "run_recipe", request: { source_id: other.id },
      request_key: "loci-batch:" + "8".repeat(32) + ":initial:00000",
      request_hash: "3".repeat(64), state: "succeeded", created_at: "2026-09-02T00:00:00Z",
      updated_at: "2026-09-02T00:01:00Z", progress: 1, cancel_requested: false, result_ids: [target.id], error: null,
    };
    const wrongField = { ...completed, id: "a".repeat(32), request_hash: "4".repeat(64),
      request_key: completed.request_key.slice(0, -1) + "1", request: { source_id: snapshot.sources[0].id } };
    const study = { ...snapshot, sources: [...snapshot.sources, other],
      results: [...snapshot.results, target, { ...target, id: "c".repeat(32), revision_hash: "d".repeat(64) }],
      jobs: [completed, wrongField] };
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return { image: "data:image/png;base64,view" };
      if (operation === "result") return resultPage(request, study.results);
      if (operation === "result_view") return resultView(target);
      return {};
    });
    const bridge = api({ getSnapshot: async () => study, execute });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    const rows = within(screen.getByRole("group", { name: "Latest batch" }));
    expect(rows.getByText("122 objects")).toBeVisible();
    expect(rows.getByText("Result unavailable")).toBeVisible();
    fireEvent.click(rows.getByRole("button", { name: "Open result" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: target.id })));
    expect(screen.getByLabelText("Active image")).toHaveTextContent(other.name);
    expect(await screen.findByRole("region", { name: "Result details" })).toBeVisible();
    expect(bridge.reviewResult).not.toHaveBeenCalled();
  });

  it("shows batch progress between snapshots and stops if an acknowledgement belongs to another request", async () => {
    const study = structuredClone(snapshot);
    study.sources = ["First", "Second", "Third"].map((name, index) => ({
      ...structuredClone(snapshot.sources[0]), name,
      id: String(index + 1).repeat(32), sha256: String(index + 4).repeat(64),
    }));
    study.results = [];
    let acknowledge!: () => void;
    const waiting = new Promise<void>(resolve => { acknowledge = resolve; });
    const worker = vi.fn(async (_batchId: string, jobId: string) => {
      const receipt = await vi.mocked(bridge.submitBatch!).mock.results[0].value;
      const job = receipt.jobs.find((item: ResearchJob) => item.id === jobId)!;
      if (job === receipt.jobs[1]) {
        await waiting;
        return { job: { ...job, state: "succeeded", request_hash: "f".repeat(64) } };
      }
      return { job: { ...job, state: "succeeded" } };
    });
    const bridge: ResearchDesktopApi = api({ getSnapshot: vi.fn(async () => study), runBatchJob: worker });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    fireEvent.click(screen.getByRole("button", { name: "Select all batch images" }));
    const run = screen.getByRole("button", { name: "Run batch" });
    fireEvent.click(run);
    await waitFor(() => expect(worker).toHaveBeenCalledTimes(2));
    try {
      expect(screen.getByText(/First: succeeded/)).toBeVisible();
      expect(screen.getByText(/Second: running/)).toBeVisible();
      expect(screen.getByText(/Third: queued/)).toBeVisible();
      expect(screen.getByRole("status", { name: "Batch progress" })).toHaveTextContent("1 of 3 complete");
    } finally { acknowledge(); }
    await waitFor(() => expect(run).toBeEnabled());
    expect(worker).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/does not match the queued image/)).toBeVisible();
    expect(screen.queryByText(/Second: succeeded/)).toBeNull();
  });

  it("recovers the saved queue after submission loses the reply", async () => {
    const bridge = api({});
    const submit = bridge.submitBatch!;
    bridge.submitBatch = async tasks => {
      await submit(tasks);
      throw new Error("Could not confirm batch submission.");
    };
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    fireEvent.click(screen.getByLabelText("Include Specimen in batch"));
    fireEvent.click(screen.getByRole("button", { name: "Run batch" }));
    expect(await screen.findByText("Could not confirm batch submission.")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Resume batch" })).toBeEnabled();
    expect(bridge.runBatchJob).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledOnce();
  });

  it("holds the study worker through preview and batch, then permits another preview", async () => {
    let finishPreview!: (value: unknown) => void;
    let finishRun!: (value: unknown) => void;
    const execute = vi.fn(
      (operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({
            image: "data:image/png;base64,view",
            selection: request.selection,
          });
        if (operation === "preview_recipe")
          return new Promise((resolve) => {
            finishPreview = resolve;
          });
        if (operation === "run_recipe")
          return new Promise((resolve) => {
            finishRun = resolve;
          });
        return Promise.resolve({});
      },
    );
    const bridge = api({ execute });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    const included = screen.getByLabelText("Include Specimen in batch");
    fireEvent.click(included);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const batch = screen.getByRole("button", {
      name: "Run batch",
    });
    expect(batch).toBeDisabled();
    expect(included).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previewing…" })).toBeDisabled();
    fireEvent.click(batch);
    expect(
      execute.mock.calls.filter(([operation]) => operation === "run_recipe"),
    ).toHaveLength(0);
    finishPreview({ object_count: 2 });
    await waitFor(() => expect(batch).toBeEnabled());
    expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled();
    fireEvent.click(batch);
    expect(batch).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    await waitFor(() => expect(bridge.runBatchJob).toHaveBeenCalledOnce());
    expect(screen.getByText(/Specimen: running/)).toBeVisible();
    finishRun({ result: { id: "9".repeat(32) } });
    await waitFor(() => expect(batch).toBeEnabled());
    expect(await screen.findByText(/Specimen: succeeded/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(
      execute.mock.calls.filter(
        ([operation]) => operation === "preview_recipe",
      ),
    ).toHaveLength(2);
    finishPreview({ object_count: 2 });
    await waitFor(() => expect(batch).toBeEnabled());
  });

  it.each(["returned", "interrupted", "unconfirmed", "failed"])("submits every source and stops before the next queued item (%s)", async response => {
    const second = { ...structuredClone(snapshot.sources[0]), id: "f".repeat(32), name: "Second" };
    const study = { ...structuredClone(snapshot), sources: [snapshot.sources[0], second] };
    const batchId = "8".repeat(32);
    const jobs = study.sources.map((item, index): ResearchJob => ({
      id: (index + 1).toString(16).padStart(32, "0"),
      operation: "run_recipe",
      request: { source_id: item.id, selection: {}, recipe: {} },
      request_key: `loci-batch:${batchId}:initial:${String(index).padStart(5, "0")}`,
      request_hash: (index + 10).toString(16).padStart(64, "0"),
      state: "queued",
      created_at: `2026-09-08T00:00:0${index}Z`,
      updated_at: `2026-09-08T00:00:0${index}Z`,
      progress: 0,
      cancel_requested: false,
      result_ids: [],
      error: null,
    }));
    let finishFirst!: (value: unknown) => void;
    const submitBatch = vi.fn(async (_tasks: ResearchBatchTask[]) => {
      study.jobs = structuredClone(jobs);
      return { batch_id: batchId, jobs };
    });
    const runBatchJob = vi.fn().mockImplementation(() =>
      new Promise((resolve, reject) => {
        finishFirst = value => {
          if (response === "returned") resolve(value);
          else reject(new Error(response === "failed" ? "Could not write the result." : "Analysis cancelled."));
        };
      }));
    const cancelJob = vi.fn().mockResolvedValue({});
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(study),
      submitBatch,
      runBatchJob,
      cancelJob,
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    fireEvent.click(screen.getByLabelText("Include Specimen in batch"));
    fireEvent.click(screen.getByLabelText("Include Second in batch"));
    fireEvent.click(screen.getByRole("button", { name: "Run batch" }));

    await waitFor(() => expect(submitBatch).toHaveBeenCalledOnce());
    expect(submitBatch.mock.calls[0][0]).toHaveLength(2);
    await waitFor(() => expect(runBatchJob).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Specimen: running/)).toBeVisible();
    expect(screen.getByText(/Second: queued/)).toBeVisible();
    expect(study.jobs[0].state).toBe("queued");
    fireEvent.click(screen.getByRole("button", { name: "Stop batch" }));
    expect(cancelJob).toHaveBeenCalledWith(jobs[0].id);
    study.jobs[0] = { ...jobs[0], state: response === "failed" ? "failed" : "cancelled" };
    if (response === "unconfirmed") study.jobs[0].request_hash = "4".repeat(64);
    finishFirst({ job: study.jobs[0] });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop batch" })).toBeNull());
    expect(runBatchJob).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Analysis cancelled.")).toBeNull();
    if (response === "failed") expect(screen.getByText("Could not write the result.")).toBeVisible();
    else if (response === "unconfirmed") expect(screen.getByText(/Could not confirm the stop/)).toBeVisible();
    else expect(screen.getByText(/Specimen: cancelled/)).toBeVisible();
  });

  it("pauses source refinement while resuming a durable batch and retains the viewer", async () => {
    const batchId = "8".repeat(32);
    const job: ResearchJob = {
      id: "1".padStart(32, "0"),
      operation: "run_recipe",
      request: { source_id: snapshot.sources[0].id, selection: {}, recipe: {} },
      request_key: `loci-batch:${batchId}:initial:00000`,
      request_hash: "a".repeat(64),
      state: "queued",
      created_at: "2026-09-08T00:00:00Z",
      updated_at: "2026-09-08T00:00:00Z",
      progress: 0,
      cancel_requested: false,
      result_ids: [],
      error: null,
    };
    const queuedStudy: ResearchSnapshot = { ...snapshot, jobs: [job] };
    let finishResume!: () => void;
    let rejectTile!: (error: Error) => void;
    let delayed = false;
    let main!: HTMLElement;
    const resumeBatch = vi.fn(() => new Promise<ResearchBatchReceipt>((resolve) => {
      expect(main).toHaveAttribute("inert");
      finishResume = () => resolve({ batch_id: batchId, jobs: [job] });
    }));
    const runBatchJob = vi.fn().mockResolvedValue({
      job: { ...job, state: "succeeded", progress: 1 },
    });
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(queuedStudy),
      resumeBatch,
      runBatchJob,
    });
    const original = bridge.execute;
    bridge.execute = vi.fn(async (operation, request) => {
      if (operation === "viewer_tile" && !request.overview && !delayed) {
        delayed = true;
        return new Promise((_, reject) => { rejectTile = reject; });
      }
      return original(operation, request);
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    main = await screen.findByRole("main", { name: "Research workspace" });
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(delayed).toBe(true));
    const previousCamera = viewer.getAttribute("data-camera");
    await openTool("Results", "Study");
    const resume = await screen.findByRole("button", { name: "Resume batch" });

    fireEvent.click(resume);
    await waitFor(() => expect(resumeBatch).toHaveBeenCalledWith(batchId));
    expect(main).toHaveAttribute("inert");
    expect(resume).toBeDisabled();
    rejectTile(new Error("Wait for the study to finish opening."));
    await Promise.resolve();
    finishResume();

    await waitFor(() => expect(runBatchJob).toHaveBeenCalledWith(batchId, job.id));
    await waitFor(() => expect(main).not.toHaveAttribute("inert"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Image viewer: Specimen")).toBe(viewer);
    expect(viewer).toHaveAttribute("data-camera", previousCamera);
    await waitFor(() => expect(resume).toBeEnabled());
  });

  it("releases study controls after a failed preview without submitting a batch", async () => {
    const execute = vi.fn(
      (operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({
            image: "data:image/png;base64,view",
            selection: request.selection,
          });
        if (operation === "preview_recipe")
          return Promise.reject(
            new Error("The exact source no longer matches"),
          );
        return Promise.resolve({});
      },
    );
    render(<ResearchWorkbench api={api({ execute })} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    fireEvent.click(screen.getByLabelText("Include Specimen in batch"));
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The exact source no longer matches",
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled(),
    );
    expect(
      screen.getByRole("button", { name: "Run batch" }),
    ).toBeEnabled();
    expect(
      execute.mock.calls.filter(([operation]) => operation === "run_recipe"),
    ).toHaveLength(0);
  });

  it("records per-source batch failure and sends reviewed study comparison ids", async () => {
    const second = structuredClone(snapshot.sources[0]);
    second.id = "f".repeat(32);
    second.name = "Second";
    const study = structuredClone(snapshot);
    study.sources.push(second);
    study.results[0].review = { disposition: "reviewed" };
    study.samples = [{ id: study.sources[0].id, revision: 1,
      data: { study: study.project.title, condition: "Control", sample: "Sample", biological_replicate: "R1" } }];
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(study),
      execute: vi.fn((operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({ image: "data:image/png;base64,view" });
        if (operation === "preview_recipe")
          return Promise.resolve({ object_count: 4 });
        if (operation === "run_recipe")
          return request.source_id === second.id
            ? Promise.reject(new Error("selection is outside source"))
            : Promise.resolve({ result: { id: "9".repeat(32) } });
        if (operation === "study_summary") {
          const row = study.results[0];
          return Promise.resolve({
            purpose: "reviewed", unit: "um^2", images_only: false,
            record_audit: [{ result_id: row.id, revision_hash: row.revision_hash, source_id: row.source_id, excluded: false, review: row.review }],
            images: [{ result_id: row.id, source_id: row.source_id, revision: row.revision_hash, mean: 2, n_objects: 1, sample_revision: 1 }],
            summaries: [{
              condition: "Control", n_objects: 1, n_images: 1, n_biological_replicates: 1,
              mean: 2, sd: null, unassigned_images: 0,
            }],
          });
        }
        return Promise.resolve({});
      }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    fireEvent.click(screen.getByLabelText("Include Specimen in batch"));
    fireEvent.click(screen.getByLabelText("Include Second in batch"));
    fireEvent.click(screen.getByText("Run batch"));
    expect(await screen.findByText(/Second: failed/)).toBeVisible();
    await openTool("Results", "Study", "summary");
    fireEvent.click(document.querySelector<HTMLInputElement>(`input[data-study-result="${"c".repeat(32)}"]`)!);
    fireEvent.click(screen.getByText("Summarize"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith("study_summary", {
        result_ids: ["c".repeat(32)],
        value: "measure", purpose: "reviewed",
      }),
    );
    const measured = within(await screen.findByRole("region", { name: "Measurement summary" }));
    expect(measured.getByText("Control")).toBeVisible();
    expect(measured.getByText("Biological replicates").nextElementSibling).toHaveTextContent("1");
    expect(measured.getByText("SD (µm²)").nextElementSibling).toHaveTextContent("—");
    fireEvent.change(screen.getByLabelText("Batch export contents"), {
      target: { value: "summary-only" },
    });
    fireEvent.click(screen.getByText("Export selected reviewed results"));
    await waitFor(() => expect(bridge.exportBatch).toHaveBeenCalledWith([{
      source_id: snapshot.sources[0].id,
      source_sha256: snapshot.sources[0].sha256,
      result_id: "c".repeat(32),
      revision_hash: "d".repeat(64),
    }], { mode: "summary-only" }));
  });
  it("exports a pending review package without marking results reviewed", async () => {
    const study = structuredClone(snapshot);
    study.results[0].review = { disposition: "pending" };
    const source = study.sources[0];
    source.metadata = { ...source.metadata, sample_semantics: "RGB", channel_dtypes: ["uint8"],
      channel_names: ["RGB"], dimensions: { x: 64, y: 48, z: 1, t: 1, c: 1 } };
    study.results[0].arrays = { labels: { shape: [48, 64], dtype: "uint16" } };
    study.results[0].selection = { x: 0, y: 0, width: 64, height: 48, t: 0, c: 0, z: 0, level: 0 };
    const exportReviewPackage = vi.fn().mockResolvedValue({
      schema: "loci.review-package-receipt/v1", status: "provisional-review-material",
      basename: "Synthetic RGB collection", image_count: 1,
      manifest_sha256: "e".repeat(64), summary_name: "counts.csv",
    });
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(study), exportReviewPackage });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study", "summary");
    fireEvent.click(document.querySelector<HTMLInputElement>(`input[data-study-result="${study.results[0].id}"]`)!);
    expect(screen.getByText("Export selected reviewed results")).toBeDisabled();
    expect(screen.getByLabelText("Folder name")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Folder name"), {
      target: { value: "Synthetic RGB collection" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Export counts & outlines…$/ }));
    await waitFor(() => expect(exportReviewPackage).toHaveBeenCalledWith([{
      source_id: study.sources[0].id, source_sha256: study.sources[0].sha256,
      result_id: study.results[0].id, revision_hash: study.results[0].revision_hash,
    }], { rootLabel: "Synthetic RGB collection" }));
    expect(await screen.findByText(/Saved 1 image and counts.csv/)).toBeVisible();
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    expect(screen.getByText("Export selected reviewed results")).toBeDisabled();
  });

  it("compares two exact reviewed run groups and renders the reproducibility receipt", async () => {
    const secondSource = {
      ...structuredClone(snapshot.sources[0]),
      id: "f".repeat(32),
      name: "Second specimen",
      sha256: "1".repeat(64),
    };
    const result = (
      id: string,
      sourceId: string,
      revision: string,
      disposition: "reviewed" | "excluded" | "pending",
    ) => ({
      ...structuredClone(snapshot.results[0]),
      id,
      source_id: sourceId,
      revision_hash: revision,
      review: { disposition },
    });
    const runA = [
      result("2".repeat(32), snapshot.sources[0].id, "a".repeat(64), "reviewed"),
      result("3".repeat(32), secondSource.id, "b".repeat(64), "reviewed"),
    ];
    const runB = [
      result("4".repeat(32), snapshot.sources[0].id, "c".repeat(64), "excluded"),
      result("5".repeat(32), secondSource.id, "d".repeat(64), "reviewed"),
    ];
    const pending = result(
      "6".repeat(32),
      snapshot.sources[0].id,
      "e".repeat(64),
      "pending",
    );
    const study = {
      ...structuredClone(snapshot),
      sources: [structuredClone(snapshot.sources[0]), secondSource],
      results: [...runA, ...runB, pending],
    };
    const comparison = {
      schema: "loci.study-run-comparison/v1",
      value: "measure",
      unit: "pixel^2",
      method: "7".repeat(64),
      run_scope: "same-grid",
      independent_n_basis:
        "biological replicate means; objects and images are correlated",
      left: {
        bindings: runA.map((item) => ({
          result_id: item.id,
          revision_hash: item.revision_hash,
          source_id: item.source_id,
          source_sha256:
            item.source_id === secondSource.id
              ? secondSource.sha256
              : snapshot.sources[0].sha256,
          review: { disposition: "reviewed" },
        })),
      },
      right: {
        bindings: runB.map((item) => ({
          result_id: item.id,
          revision_hash: item.revision_hash,
          source_id: item.source_id,
          source_sha256:
            item.source_id === secondSource.id
              ? secondSource.sha256
              : snapshot.sources[0].sha256,
          review: item.review,
        })),
      },
      comparisons: [
        {
          condition: "control",
          left_mean: 6,
          right_mean: 8,
          difference: 2,
          left_n_biological_replicates: 2,
          right_n_biological_replicates: 1,
        },
      ],
      p_values: null,
      interpretation:
        "descriptive run comparison; no hypothesis tests on correlated objects",
      receipt_sha256: "9".repeat(64),
    };
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(study),
      execute: vi.fn((operation: string) =>
        operation === "view"
          ? Promise.resolve({ image: "data:image/png;base64,view" })
          : operation === "study_compare"
            ? Promise.resolve(comparison)
            : Promise.resolve({}),
      ),
    });
    const mounted = render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Results", "Study");
    for (const item of runA)
      fireEvent.click(document.querySelector<HTMLInputElement>(`[data-run-result="${item.id}"] input[data-run="A"]`)!);
    for (const item of runB)
      fireEvent.click(document.querySelector<HTMLInputElement>(`[data-run-result="${item.id}"] input[data-run="B"]`)!);
    expect(
      document.querySelector<HTMLInputElement>(`[data-run-result="${pending.id}"] input[data-run="A"]`)!,
    ).toBeDisabled();
    fireEvent.click(screen.getByText("Compare run A with run B"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith("study_compare", {
        left_result_ids: runA.map((item) => item.id),
        right_result_ids: runB.map((item) => item.id),
        value: "measure",
      }),
    );
    const table = await screen.findByLabelText("Study run comparison");
    expect(table).toHaveTextContent("control");
    expect(table).toHaveTextContent("6");
    expect(table).toHaveTextContent("8");
    expect(table).toHaveTextContent("2");
    const receipt = screen.getByRole("region", { name: "Study run comparison receipt" });
    const technicalRecord = within(receipt).getByText("Technical record").closest("details")!;
    expect(technicalRecord).not.toHaveAttribute("open");
    fireEvent.click(within(receipt).getByText("Technical record"));
    expect(within(receipt).getByText(/Receipt: 9999999999999999/)).toBeVisible();
    expect(screen.getByLabelText("Run A exact revision bindings")).toHaveTextContent(
      `Result ${runA[0].id}; revision ${runA[0].revision_hash}`,
    );
    expect(screen.getByLabelText("Run B exact revision bindings")).toHaveTextContent(
      "excluded",
    );
    fireEvent.click(document.querySelector<HTMLButtonElement>(`[data-run-result="${runA[0].id}"] button[data-review="excluded"]`)!);
    await waitFor(() =>
      expect(bridge.reviewResult).toHaveBeenCalledWith(
        runA[0].id,
        runA[0].revision_hash,
        "excluded",
      ),
    );
    mounted.unmount();

    const reopenedStudy = {
      ...study,
      comparisons: [
        {
          id: "9".repeat(32),
          revision: 1,
          updated_at: "2026-09-07T00:00:00+00:00",
          data: {
            request: {
              left_result_ids: runA.map((item) => item.id),
              right_result_ids: runB.map((item) => item.id),
              value: "measure",
            },
            receipt: comparison,
          },
        },
      ],
    };
    render(
      <ResearchWorkbench
        api={api({ getSnapshot: vi.fn().mockResolvedValue(reopenedStudy) })}
        onBack={vi.fn()}
      />,
    );
    await openTool("Results", "Study");
    expect(await screen.findByLabelText("Study run comparison")).toBeVisible();
    expect(document.querySelector<HTMLInputElement>(`[data-run-result="${runA[0].id}"] input[data-run="A"]`)!).toBeChecked();
    expect(document.querySelector<HTMLInputElement>(`[data-run-result="${runB[0].id}"] input[data-run="B"]`)!).toBeChecked();
  });
  it("renders the initial correction plane when the child reports its unchanged XY view on mount", async () => {
    const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return Promise.resolve({ image: "data:image/png;base64,source" });
      if (operation === "result") return Promise.resolve(resultPage(request, snapshot.results));
      if (operation === "result_view") {
        const axis = (request.axis as "x" | "y" | "z") ?? "z";
        const index = Number(request.index ?? 1);
        return Promise.resolve({
          ...resultView(snapshot.results[0], axis, index),
          image: `data:image/png;base64,${axis}${index}`,
        });
      }
      if (operation === "correction_info") return Promise.resolve({
        result_id: snapshot.results[0].id,
        revision_hash: snapshot.results[0].revision_hash,
        label_sha256: "1".repeat(64),
        shape: [3, 48, 64],
        label_ids: [1, 2],
        parent_id: null,
        measurement_channels: [
          { index: 0, name: "Raw 1", basis: "raw-source-channel-values" },
        ],
        derived_measurement_arrays: null,
      });
      return Promise.resolve({});
    });
    render(<ResearchWorkbench api={api({ execute })} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    await screen.findByText(/Label fingerprint/);
    const image = await screen.findByAltText("Exact selected result revision");
    expect(image).toHaveAttribute("src", "data:image/png;base64,z0");
    expect(screen.queryByText("Loading exact correction plane…")).not.toBeInTheDocument();
    expect(execute).toHaveBeenCalledWith("result_view", {
      result_id: snapshot.results[0].id,
      axis: "z",
      index: 0,
      labels: true,
    });
    fireEvent.change(screen.getByLabelText("Correction plane"), { target: { value: "XZ" } });
    await waitFor(() => expect(screen.getByAltText("Exact selected result revision")).toHaveAttribute("src", "data:image/png;base64,y0"));
    await openTool("View", "Display");
    expect(screen.getByAltText("Exact selected result revision")).toBeVisible();
    expect(screen.queryByText("Export rendered image")).toBeNull();
    expect(screen.queryByText("Histogram & levels")).toBeNull();
    expect(screen.queryByLabelText("Z plane")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show original image" }));
    expect(await screen.findByLabelText("Z plane")).toBeVisible();
    expect(screen.queryByAltText("Exact selected result revision")).toBeNull();
  });

  it("keeps a superseded history plane quiet while the current correction request waits in the real viewer queue", async () => {
    let release!: () => void;
    const decoding = new Promise<void>(resolve => { release = resolve; });
    const queue = new ViewerRequestQueue(async (operation, value) => {
      if (operation === "viewer_tile") { await decoding; return {}; }
      const request = value as Record<string, unknown>;
      return { ...resultView(snapshot.results[0], "z", Number(request.index ?? 1)),
        image: `data:image/png;base64,z${Number(request.index ?? 1)}` };
    });
    const active = queue.request("viewer_tile", {});
    const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return Promise.resolve({ image: "data:image/png;base64,source" });
      if (operation === "result") return Promise.resolve(resultPage(request, snapshot.results));
      if (operation === "result_view") return queue.request(operation, request);
      if (operation === "correction_info") return Promise.resolve(correctionInfo());
      return Promise.resolve({});
    });
    render(<ResearchWorkbench api={api({ execute })} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    await waitFor(() => expect(execute.mock.calls.filter(([operation]) => operation === "result_view")).toHaveLength(2));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => { release(); await active; });
    expect(await screen.findByAltText("Exact selected result revision")).toHaveAttribute("src", "data:image/png;base64,z0");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["Current decoder failed.", "View superseded by a newer request."])(
    "keeps a current correction-plane failure visible: %s", async (failure) => {
      const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
        if (operation === "view") return Promise.resolve({ image: "data:image/png;base64,source" });
        if (operation === "result") return Promise.resolve(resultPage(request, snapshot.results));
        if (operation === "result_view") return request.index === undefined
          ? Promise.resolve(resultView()) : Promise.reject(new Error(failure));
        if (operation === "correction_info") return Promise.resolve(correctionInfo());
        return Promise.resolve({});
      });
      render(<ResearchWorkbench api={api({ execute })} onBack={vi.fn()} />);
      await selectHistoryResult();
      await openTool("Annotate", "Correction");
      expect(await screen.findByRole("alert")).toHaveTextContent(failure);
      expect(screen.queryByAltText("Exact selected result revision")).not.toBeInTheDocument();
    },
  );

  it("keeps a current history-plane failure visible", async () => {
    const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return Promise.resolve({ image: "data:image/png;base64,source" });
      if (operation === "result") return Promise.resolve(resultPage(request, snapshot.results));
      if (operation === "result_view") return Promise.reject(new Error("Current history decoder failed."));
      return Promise.resolve({});
    });
    render(<ResearchWorkbench api={api({ execute })} onBack={vi.fn()} />);
    await selectHistoryResult();
    expect(await screen.findByRole("alert")).toHaveTextContent("Current history decoder failed.");
  });

  it("ignores a failed correction-plane request after its effect scope is abandoned", async () => {
    let rejectPlane!: (error: Error) => void;
    const plane = new Promise((_, reject) => { rejectPlane = reject; });
    const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
      if (operation === "view") return Promise.resolve({ image: "data:image/png;base64,source" });
      if (operation === "result") return Promise.resolve(resultPage(request, snapshot.results));
      if (operation === "result_view") return request.index === undefined
        ? Promise.resolve(resultView()) : plane;
      if (operation === "correction_info") return Promise.resolve(correctionInfo());
      return Promise.resolve({});
    });
    render(<ResearchWorkbench api={api({ execute })} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    await waitFor(() => expect(execute).toHaveBeenCalledWith("result_view", expect.objectContaining({ index: 0 })));
    await openTool("View", "Display");
    await act(async () => { rejectPlane(new Error("Abandoned correction decoder failed.")); await Promise.resolve(); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders the requested correction axis and index before mapping native plane pixels", async () => {
    const child = {
      ...snapshot.results[0],
      id: "e".repeat(32),
      revision_hash: "f".repeat(64),
      kind: "corrected-labels",
      parent_id: snapshot.results[0].id,
      review: null,
    };
    let resolveOlder!: (value: unknown) => void;
    const execute = vi.fn(
      (operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({ image: "data:image/png;base64,source" });
        if (operation === "result")
          return Promise.resolve(resultPage(request, [...snapshot.results, child]));
        if (operation === "correction_info")
          return Promise.resolve({
            result_id: snapshot.results[0].id,
            revision_hash: snapshot.results[0].revision_hash,
            label_sha256: "1".repeat(64),
            shape: [3, 48, 64],
            label_ids: [1, 2],
            parent_id: null,
            measurement_channels: [
              { index: 0, name: "Raw 1", basis: "raw-source-channel-values" },
            ],
            derived_measurement_arrays: null,
          });
        if (operation === "result_view") {
          const axis = (request.axis as "x" | "y" | "z") ?? "z";
          const index = Number(request.index ?? 1);
          if (axis === "y" && index === 0)
            return new Promise((resolve) => {
              resolveOlder = resolve;
            });
          return Promise.resolve({
            ...resultView(snapshot.results[0], axis, index),
            image: `data:image/png;base64,${axis}${index}`,
          });
        }
        if (operation === "correct_result")
          return Promise.resolve({ result: child });
        if (operation === "select_result")
          return Promise.resolve({
            result: child,
            selection: {
              id: snapshot.sources[0].id,
              revision: 1,
              data: { result_id: child.id, revision_hash: child.revision_hash },
            },
          });
        return Promise.resolve({});
      },
    );
    render(<ResearchWorkbench api={api({ execute })} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    await screen.findByText(/Label fingerprint/);
    fireEvent.change(screen.getByLabelText("Correction label"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "paint" } });
    fireEvent.change(screen.getByLabelText("Correction plane"), {
      target: { value: "XZ" },
    });
    fireEvent.change(screen.getByLabelText("Correction plane index"), {
      target: { value: "2" },
    });
    const image = await screen.findByAltText("Exact selected result revision");
    expect(image).toHaveAttribute("src", "data:image/png;base64,y2");
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 126,
      height: 100,
    } as DOMRect);
    fireEvent.pointerDown(image, { clientX: 63, clientY: 50 });
    fireEvent.click(screen.getByText("Commit brush"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "correct_result",
        expect.objectContaining({
          operations: [
            expect.objectContaining({
              plane: "XZ",
              index: 2,
              points: [{ u: 32, v: 1 }],
            }),
          ],
        }),
      ),
    );
    resolveOlder({
      ...resultView(snapshot.results[0], "y", 0),
      image: "data:image/png;base64,stale",
    });
    await waitFor(() =>
      expect(image).toHaveAttribute("src", "data:image/png;base64,y2"),
    );
  });

  it("clears a previous recipe refusal when the researcher retries with a larger allowance", async () => {
    let attempts = 0;
    const execute = vi.fn(async (operation: string) => {
      if (operation === "run_recipe" && ++attempts === 1)
        throw new Error("Recipe estimate exceeds its allowance");
      return {};
    });
    const bridge = api({ execute });
    const releaseSourceView = holdSourceView(bridge);
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    const run = screen.getByRole("button", { name: "Run recipe" });
    expect(run).toBeDisabled();
    fireEvent.click(run);
    await act(async () => { releaseSourceView(); });
    expect(run).toBeEnabled();
    expect(attempts).toBe(0);
    await act(async () => { fireEvent.click(run); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Recipe estimate exceeds its allowance");
    expect(attempts).toBe(1);
    expect(execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      recipe: expect.objectContaining({ working_bytes: 512 * 1024 ** 2 }),
    }));
    fireEvent.change(screen.getByLabelText("Recipe memory allowance"), { target: { value: String(1024 ** 3) } });
    expect(run).toBeEnabled();
    await act(async () => { fireEvent.click(run); });
    expect(execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({
      recipe: expect.objectContaining({ working_bytes: 1024 ** 3 }),
    }));
    expect(attempts).toBe(2);
    expect(run).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("uses an explicit valid projection range, deletes it for 2D, and starts fitted", async () => {
    const execute = vi.fn((operation: string) =>
      operation === "view"
        ? Promise.resolve({ image: "data:image/png;base64,view" })
        : Promise.resolve({}),
    );
    render(<ResearchWorkbench api={api({ execute })} onBack={vi.fn()} />);
    const sourceImage = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(
      JSON.parse(sourceImage.getAttribute("data-camera")!).scale,
    ).toBeGreaterThan(1));
    fireEvent.click(screen.getByRole("button", { name: "1:1" }));
    await waitFor(() => expect(
      JSON.parse(sourceImage.getAttribute("data-camera")!).scale,
    ).toBeCloseTo(1 / window.devicePixelRatio));
    fireEvent.change(screen.getByLabelText("Display scope"), {
      target: { value: "max" },
    });
    await waitFor(() => expect(execute).toHaveBeenCalledWith("view",
      expect.objectContaining({ projection: "max",
        selection: expect.objectContaining({ z: 0, z_stop: 3 }) })));
    expect(screen.getByText("Z 1–3, display projection")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Display scope"), {
      target: { value: "plane" },
    });
    expect(screen.queryByText(/display projection/)).not.toBeInTheDocument();
    await openTool("Analyze", "Analyze");
    fireEvent.click(screen.getByText("Run recipe"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "run_recipe",
        expect.objectContaining({
          selection: expect.not.objectContaining({ z_stop: expect.anything() }),
        }),
      ),
    );
  });

  it("ignores delayed correction information after switching sources", async () => {
    const second = {
      ...snapshot.sources[0],
      id: "9".repeat(32),
      name: "Other source",
    };
    const changed = { ...snapshot, sources: [...snapshot.sources, second] };
    let resolveInfo!: (value: unknown) => void;
    const execute = vi.fn(
      (operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({ image: "data:image/png;base64,view" });
        if (operation === "result")
          return Promise.resolve(resultPage(request, changed.results));
        if (operation === "result_view")
          return Promise.resolve(
            resultView(
              snapshot.results[0],
              (request.axis as "x" | "y" | "z") ?? "z",
              Number(request.index ?? 1),
            ),
          );
        if (operation === "correction_info")
          return new Promise((resolve) => {
            resolveInfo = resolve;
          });
        return Promise.resolve({});
      },
    );
    render(
      <ResearchWorkbench
        api={api({ getSnapshot: vi.fn().mockResolvedValue(changed), execute })}
        onBack={vi.fn()}
      />,
    );
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    fireEvent.click(screen.getByRole("button", { name: "Other source" }));
    resolveInfo({
      result_id: snapshot.results[0].id,
      revision_hash: snapshot.results[0].revision_hash,
      label_sha256: "1".repeat(64),
      shape: [3, 48, 64],
      label_ids: [1],
      parent_id: null,
      measurement_channels: [
        { index: 0, name: "Raw 1", basis: "raw-source-channel-values" },
      ],
      derived_measurement_arrays: null,
    });
    expect(
      await screen.findByText("Select a segmentation result to edit its labels or ROIs."),
    ).toBeVisible();
    expect(screen.queryByText(/Label fingerprint/)).not.toBeInTheDocument();
  });
  it("maps correction canvas points through the actual result image and binds an immutable child to its SHA", async () => {
    const picks: ((value: unknown) => void)[] = [];
    const child: ResearchSnapshot["results"][number] = {
      ...snapshot.results[0],
      id: "e".repeat(32),
      kind: "corrected-labels",
      revision_hash: "f".repeat(64),
      parent_id: snapshot.results[0].id,
      review: null,
    };
    const bridge = api({
      execute: vi.fn((operation: string, request: Record<string, unknown>) => {
        if (operation === "result_label_at") return new Promise(resolve => picks.push(resolve));
        if (operation === "view")
          return Promise.resolve({ image: "data:image/png;base64,view" });
        if (operation === "result")
          return Promise.resolve(resultPage(request, [...snapshot.results, child]));
        if (operation === "result_view") {
          const target =
            request.result_id === child.id ? child : snapshot.results[0];
          return Promise.resolve(
            resultView(
              target,
              (request.axis as "x" | "y" | "z") ?? "z",
              Number(request.index ?? 1),
            ),
          );
        }
        if (operation === "correction_info")
          return Promise.resolve({
            result_id: snapshot.results[0].id,
            revision_hash: snapshot.results[0].revision_hash,
            label_sha256: "1".repeat(64),
            shape: [3, 48, 64],
            label_ids: [1, 2],
            parent_id: null,
            measurement_channels: [
              { index: 0, name: "Raw 1", basis: "raw-source-channel-values" },
            ],
            derived_measurement_arrays: null,
          });
        if (operation === "correct_result")
          return Promise.resolve({ result: child, measurements: [] });
        if (operation === "select_result")
          return Promise.resolve({
            result: child,
            selection: {
              id: snapshot.sources[0].id,
              revision: 1,
              data: { result_id: child.id, revision_hash: child.revision_hash },
            },
          });
        return Promise.resolve({});
      }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    await screen.findByText(/Label fingerprint/);
    expect(screen.getByLabelText("Correction tool")).toHaveValue("pick");
    const image = screen.getByAltText("Exact selected result revision");
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 50,
      width: 128,
      height: 96,
    } as DOMRect);
    const pick = () => fireEvent.pointerDown(image, { clientX: 164, clientY: 98 });
    const picked = (label: number) => ({ label, result_id: snapshot.results[0].id, revision_hash: snapshot.results[0].revision_hash });
    const label = screen.getByLabelText("Correction label");
    pick();
    expect(bridge.execute).toHaveBeenCalledWith("result_label_at", { result_id: snapshot.results[0].id, revision_hash: snapshot.results[0].revision_hash, axis: "z", index: 0, u: 32, v: 24 });
    await act(async () => { picks[0](picked(2)); });
    expect(label).toHaveValue("2");
    pick();
    expect(screen.getByText("Delete selected label")).toBeDisabled();
    await act(async () => { picks[1](picked(0)); });
    expect(label).toHaveValue("");
    pick();
    fireEvent.change(label, { target: { value: "1" } });
    await act(async () => { picks[2](picked(2)); });
    expect(label).toHaveValue("1");
    pick();
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "roi" } });
    await act(async () => { picks[3](picked(2)); });
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "paint" } });
    expect(screen.getByLabelText("Correction label")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Correction label"), { target: { value: "1" } });
    pick();
    expect(await screen.findByText(/\b1 drawn point$/)).toBeVisible();
    fireEvent.click(screen.getByText("Commit brush"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith(
        "correct_result",
        expect.objectContaining({
          result_id: "c".repeat(32),
          revision_hash: "d".repeat(64),
          operations: [
            expect.objectContaining({
              expected_input_sha256: "1".repeat(64),
              label: 1,
              points: [{ u: 32, v: 24 }],
            }),
          ],
        }),
      ),
    );
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith(
        "result",
        expect.objectContaining({ result_id: child.id }),
      ),
    );
  });

  it("fits a non-square plane without letterboxing its pixel bounds and maps voxel centers", async () => {
    let notifyResize!: () => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          notifyResize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const child: ResearchSnapshot["results"][number] = {
      ...snapshot.results[0],
      id: "8".repeat(32),
      kind: "corrected-labels",
      revision_hash: "9".repeat(64),
      parent_id: snapshot.results[0].id,
      review: null,
    };
    const bridge = api({
      execute: vi.fn((operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({ image: "data:image/png;base64,view" });
        if (operation === "result") return Promise.resolve(resultPage(request, [...snapshot.results, child]));
        if (operation === "result_view") {
          const target = request.result_id === child.id ? child : snapshot.results[0];
          return Promise.resolve(
            resultView(
              target,
              (request.axis as "x" | "y" | "z") ?? "z",
              Number(request.index ?? 0),
              [3, 20, 100],
            ),
          );
        }
        if (operation === "correction_info")
          return Promise.resolve({
            result_id: snapshot.results[0].id,
            revision_hash: snapshot.results[0].revision_hash,
            label_sha256: "1".repeat(64),
            shape: [3, 20, 100],
            label_ids: [1],
            parent_id: null,
            measurement_channels: [
              { index: 0, name: "Raw 1", basis: "raw-source-channel-values" },
            ],
            derived_measurement_arrays: null,
          });
        if (operation === "correct_result")
          return Promise.resolve({ result: child, measurements: [] });
        if (operation === "select_result")
          return Promise.resolve({
            result: child,
            selection: {
              id: snapshot.sources[0].id,
              revision: 1,
              data: { result_id: child.id, revision_hash: child.revision_hash },
            },
          });
        return Promise.resolve({});
      }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    await screen.findByText(/Label fingerprint/);
    fireEvent.change(screen.getByLabelText("Correction label"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "paint" } });
    const image = screen.getByAltText("Exact selected result revision");
    const frame = image.closest(".research-image-frame") as HTMLElement;
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
    } as DOMRect);
    notifyResize();
    await waitFor(() => {
      // The declared Y spacing is twice X spacing: 100 × 20 pixels are 100 × 40 physical units.
      expect(image.parentElement).toHaveStyle({ width: "190px", height: "76px" });
    });
    vi.stubGlobal("devicePixelRatio", 2);
    fireEvent.click(screen.getByRole("button", { name: "1:1" }));
    await waitFor(() => expect(image.parentElement).toHaveStyle({ width: "50px", height: "20px" }));
    fireEvent.click(screen.getByRole("button", { name: "Fit" }));
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
      left: 5,
      top: 62,
      width: 190,
      height: 76,
    } as DOMRect);
    fireEvent.pointerDown(image, { clientX: 100, clientY: 100 });
    expect(screen.getByLabelText("Correction drawing preview")).toHaveAttribute(
      "viewBox",
      "-0.5 -0.5 100 20",
    );
    fireEvent.click(screen.getByText("Commit brush"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith(
        "correct_result",
        expect.objectContaining({
          operations: [expect.objectContaining({ points: [{ u: 50, v: 10 }] })],
        }),
      ),
    );
  });
  it("locates a detached score table label on the verified mask pixel, even beyond the result preview", async () => {
    const active = structuredClone(snapshot);
    const source = active.sources[0], mask = active.results[0], model = specialist("nimbus-v1");
    const dimensions = { x: 64, y: 64, z: 1, t: 1, c: 1, s: 1 };
    source.source_kind = "native";
    source.metadata = { dimensions, levels: [{ index: 0, dimensions }], axes: "TCZYX", selected_series: 0,
      sample_semantics: "none", channel_names: ["Marker"], channel_dtypes: ["uint8"] };
    mask.source_sha256 = source.sha256;
    mask.object_count = 201;
    mask.selection = { x: 0, y: 0, width: 64, height: 64, z: 0, t: 0, c: 0, level: 0 };
    mask.geometry = { axes: "YX", unit: "pixel", affine: [[1,0,0,0], [0,1,0,0], [0,0,1,0], [0,0,0,1]] };
    mask.arrays = { image: { shape: [64, 64] }, labels: { shape: [64, 64] } };
    const rows = Array.from({ length: 201 }, (_, i) => ({ label: 3 * i + 1, score: i / 201, mean_intensity: 30, area_px: 8 }));
    const preview = rows.slice(0, 200).map(({ label }) => ({ label, centroid_index: [4, 6] }));
    let completeLocate!: () => void;
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active), specialistStatus: vi.fn().mockResolvedValue({
      model_id: model.id, sha256: model.sha256, size_bytes: model.size_bytes, ready: true, platform_supported: true,
      model_ready: true, runtime_ready: true,
    }), execute: vi.fn(async (operation, request) => {
      if (operation === "result") return resultPage(request, active.results, preview);
      if (operation === "result_view") return { ...resultView(mask, "z", 0, [64, 64]), geometry: mask.geometry,
        label_image: "data:image/png;base64,labels#viewer-64x64" };
      if (operation === "nimbus_score") return { schema: "loci.nimbus-scores/v1", ...request,
        source_id: source.id, source_sha256: source.sha256, marker: "Marker", model_id: model.id,
        model_sha256: model.sha256, normalization_value: 10, quantile: .999, total: rows.length, rows };
      if (operation === "population_locate") {
        if (request.label === 4) await new Promise<void>(resolve => { completeLocate = resolve; });
        return { ...request, point_index: request.label === 1 ? [5, 7] : [31, 23] };
      }
      return {};
    }) });
    const { owner: native, child } = inspectorPair();
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} otherDisplayAvailable />);
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(viewer).toHaveAttribute("data-prepared", "true"));
    await openAdvancedTool("Image models");
    const chooser = await screen.findByLabelText("Model", { selector: "select" });
    fireEvent.change(chooser, { target: { value: "nimbus-v1" } });
    const score = await screen.findByText("Score this field");
    await waitFor(() => expect(score).toBeEnabled());
    fireEvent.click(score);
    fireEvent.click(await screen.findByText("Table on other display"));
    const { binding } = await child.state();
    expect(native.revoke).not.toHaveBeenCalled();
    expect(viewer).toHaveAttribute("data-result-overlay", mask.id + ":" + mask.revision_hash);
    for (const label of [1, 601]) {
      canvasContext.arc.mockClear();
      await act(async () => child.edit(binding, { kind: "locate-label", label }));
      expect(bridge.execute).toHaveBeenCalledWith("population_locate", { result_id: mask.id, revision_hash: mask.revision_hash, label });
      expect(native.publish).toHaveBeenLastCalledWith(binding, expect.objectContaining({ selected: label }));
      await waitFor(() => expect(canvasContext.arc).toHaveBeenCalledWith(320, 240, 9, 0, 2 * Math.PI));
    }
    expect(preview[0].centroid_index).toEqual([4, 6]);
    expect(chooser).toHaveValue("nimbus-v1");
    await act(async () => child.edit(binding, { kind: "locate-label", label: 4 }));
    fireEvent.change(chooser, { target: { value: "axon-bf-rat" } });
    expect(native.revoke).toHaveBeenCalledWith(binding);
    await act(async () => completeLocate());
    expect(native.publish).not.toHaveBeenCalledWith(binding, expect.objectContaining({ selected: 4 }));
    expect(viewer).not.toHaveAttribute("data-result-overlay");
  });

  it.each([undefined, 0])("binds result-overlay viewing to an explicit display channel when persisted c is %s", async (persistedChannel) => {
    const active = structuredClone(snapshot);
    const source = active.sources[0];
    source.source_kind = "native";
    source.metadata.dimensions!.t = 3;
    source.metadata.levels![0].dimensions.t = 3;
    const planeGeometry = { axes: "YX", unit: "pixel", frame: "image",
      affine: [[1, 0, 0, 10], [0, 1, 0, 20], [0, 0, 1, 0], [0, 0, 0, 1]] };
    const result = active.results[0];
    result.kind = persistedChannel === undefined ? "model-segmentation" : "segmentation";
    result.source_sha256 = source.sha256;
    result.selection = { x: 10, y: 20, width: 12, height: 8, z: 0, t: 2, c: 0, level: 0 };
    // Managed model selections deliberately omit c: their input is channel-mapped.
    if (persistedChannel === undefined) delete (result.selection as Partial<ResearchSelection>).c;
    const persistedSelection = structuredClone(result.selection);
    result.geometry = planeGeometry;
    result.arrays = { image: { shape: [8, 12], dtype: "float64" } };
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active), execute: vi.fn(async (operation, request) => {
      if (operation === "result") return resultPage(request, active.results);
      if (operation === "result_view") return { ...resultView(result, "z", 0, [8, 12]),
        image: "data:image/png;base64,result#viewer-12x8", geometry: planeGeometry };
      return {};
    }) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    const channel = screen.getByLabelText("C", { exact: true });
    fireEvent.change(channel, { target: { value: "1" } });
    fireEvent.keyDown(channel, { key: "Enter" });
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_tile",
      expect.objectContaining({ overview: true, c: 1 }), expect.anything()));
    await waitFor(() => expect(viewer).toHaveAttribute("data-prepared", "true"));
    vi.mocked(bridge.execute).mockClear();
    await selectHistoryResult(persistedChannel === undefined ? /^Model segmentation,/i : /^Segmentation,/i);
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay", `${result.id}:${result.revision_hash}`));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_tile",
      expect.objectContaining({ overview: true, t: 2, z: 0, c: persistedChannel ?? 1 }), expect.anything()));
    await waitFor(() => expect(viewer).toHaveAttribute("data-prepared", "true"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(result.selection).toEqual(persistedSelection);
  });

  function renderCroppedResult({ offline = false, z = 0, secondOffline = false, rgb = false } = {}) {
    const active = structuredClone(snapshot);
    const source = active.sources[0];
    source.source_kind = "native";
    if (rgb) {
      source.metadata.sample_semantics = "RGB";
      source.metadata.channel_dtypes = ["uint8", "uint8"];
    }
    if (offline) source.locator_state = "relink-required";
    if (secondOffline) active.sources.push({
      ...source, id: "9".repeat(32), sha256: "8".repeat(64), name: "Other source", locator_state: "relink-required",
    });
    const planeGeometry = { axes: "YX", unit: "pixel", frame: "image",
      affine: [[1, 0, 0, 10], [0, 1, 0, 20], [0, 0, 1, 0], [0, 0, 0, 1]] };
    const result = active.results[0];
    result.source_sha256 = source.sha256;
    result.selection = { x: 10, y: 20, width: 12, height: 8, z, t: 0, c: rgb ? 1 : 0, level: 0 };
    result.geometry = planeGeometry;
    result.arrays = { image: { shape: [8, 12], dtype: "float64" } };
    const bridge = api({ relinkSource: vi.fn(), exportSourceView: vi.fn(async () => null), getSnapshot: vi.fn().mockResolvedValue(active), execute: vi.fn(async (operation, request) => {
      if (operation === "result") return resultPage(request, active.results, [{ label: 1, centroid_index: [2.5, 3.25] }]);
      if (operation === "result_view") return { ...resultView(result, "z", 0, [8, 12]),
        image: "data:image/png;base64,result#viewer-12x8", geometry: planeGeometry };
      if (operation === "exploration_list") return { comparisons: [
        { id: "5".repeat(32), updated_at: "2026-10-18T00:00:00Z", region_count: 1, configuration_count: 3, receipt_sha256: "4".repeat(64) },
      ] };
      return {};
    }) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    return { bridge, source, result };
  }

  it("keeps the displayed RGB image channel in compact controls and leaves the overlay on an explicit change", async () => {
    const { bridge } = renderCroppedResult({ rgb: true });
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay"));
    await openTool("Results", "Info");
    fireEvent.click(screen.getByRole("button", { name: "Adjust RGB components display" }));
    const channel = screen.getByLabelText("Display channel");
    expect(channel).toHaveValue("1");
    // The result overlay can mount before the new source request starts.
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_tile", expect.objectContaining({
      overview: true, z: 0, c: 1, channels: [expect.objectContaining({ channel: 1 })],
    }), expect.anything()));
    await waitFor(() => expect(viewer).toHaveAttribute("data-prepared", "true"));
    vi.mocked(bridge.execute).mockClear();
    fireEvent.change(channel, { target: { value: "0" } });
    expect(viewer).not.toHaveAttribute("data-result-overlay");
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_tile", expect.objectContaining({
      overview: true, z: 0, c: 0, channels: [expect.objectContaining({ channel: 0 })],
    }), expect.anything()));
    await waitFor(() => expect(viewer).toHaveAttribute("data-prepared", "true"));
    expect(channel).toHaveValue("0");
  });

  it("blocks sampling and rendered export while a replacement plane is stopped, then allows retry", async () => {
    const { bridge } = renderCroppedResult();
    const execute = bridge.execute;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let stopped = true;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_tile" && request.overview && request.z === 2 && stopped) await waiting;
      return execute(operation, request, options);
    });
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(viewer).toHaveAttribute("data-prepared", "true"));
    const display = within(document.querySelector<HTMLElement>(".source-display-local")!);
    fireEvent.click(screen.getByText("Export rendered image"));
    const save = screen.getByRole("button", { name: "Export PNG…" });
    const auto = display.getByRole("button", { name: "Auto" });
    expect(auto).toBeEnabled();
    expect(save).toBeEnabled();
    fireEvent.change(display.getByLabelText("Z plane"), { target: { value: "2" } });
    fireEvent.click(await within(viewer).findByRole("button", { name: "Stop loading" }));
    expect(viewer).toHaveAttribute("data-prepared", "false");
    expect(await within(viewer).findByText(/Showing Z 2, View loading stopped/)).toBeVisible();
    expect(auto).toBeDisabled();
    expect(save).toBeDisabled();
    expect(display.getByLabelText("Z plane")).toBeEnabled();
    const channel = document.querySelector<HTMLDetailsElement>("[data-source-channel='0']")!;
    if (!channel.open) fireEvent.click(channel.querySelector("summary")!);
    fireEvent.click(within(channel).getByText("Histogram & levels"));
    expect(await within(channel).findByText(/Waiting for the selected plane/)).toBeVisible();
    expect(bridge.execute).not.toHaveBeenCalledWith("viewer_histogram", expect.objectContaining({ z: 2 }));
    expect(bridge.exportSourceView).not.toHaveBeenCalled();
    stopped = false;
    await act(async () => release());
    expect(save).toBeDisabled();
    fireEvent.click(within(viewer).getByRole("button", { name: "Retry view" }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(auto).toBeEnabled();
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_histogram", expect.objectContaining({ z: 2 })));
    await act(async () => fireEvent.click(save));
    expect(bridge.exportSourceView).toHaveBeenCalledWith(expect.objectContaining({ view: expect.objectContaining({ z: 2 }) }));
  });

  it("uses the visible result plane for Auto, the histogram and rendered export without replacing the analysis crop", async () => {
    const { bridge, source, result } = renderCroppedResult();
    const execute = bridge.execute;
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_defaults" && request.auto) return {
        source_id: source.id, source_sha256: source.sha256,
        basis: { mode: "auto", viewport_dependent: false, t: 0, z: 0 },
        channels: [{ channel: 0, low: 15, high: 205 }, { channel: 1, low: 30, high: 150 }],
      };
      return execute(operation, request, options);
    });
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay"));
    await openTool("View", "Display");
    const z = screen.getByLabelText("Z plane");
    expect(z).toHaveAttribute("aria-valuetext", "1 of 3");
    const crop = within(document.querySelector<HTMLElement>(".analysis-region-settings")!);
    expect(crop.getByLabelText("Z")).toHaveValue("1");
    expect(crop.getByLabelText("Width")).toHaveValue("64");
    const display = within(document.querySelector<HTMLElement>(".source-display-local")!);
    // Overlay selection can precede the matching source paint.
    const auto = display.getByRole("button", { name: "Auto" });
    await waitFor(() => expect(auto).toBeEnabled());
    fireEvent.click(auto);
    await display.findByRole("button", { name: "Undo Auto" });
    expect(bridge.execute).toHaveBeenCalledWith("viewer_defaults", { source_id: source.id, z: 0, t: 0, auto: true });
    const channel = document.querySelector<HTMLDetailsElement>("[data-source-channel='0']")!;
    if (!channel.open) fireEvent.click(channel.querySelector("summary")!);
    fireEvent.click(within(channel).getByText("Histogram & levels"));
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("viewer_histogram",
      expect.objectContaining({ source_id: source.id, z: 0, t: 0 })));
    fireEvent.click(screen.getByText("Export rendered image"));
    expect(screen.getByText(/Result overlay excluded/)).toBeVisible();
    const exportPNG = async () => {
      const save = screen.getByRole("button", { name: "Export PNG…" });
      await waitFor(() => expect(save).toBeEnabled());
      const calls = vi.mocked(bridge.exportSourceView!).mock.calls.length;
      await act(async () => fireEvent.click(save));
      expect(bridge.exportSourceView).toHaveBeenCalledTimes(calls + 1);
      return vi.mocked(bridge.exportSourceView!).mock.calls.at(-1)?.[0].view as Record<string, unknown>;
    };
    expect(await exportPNG()).toMatchObject({ overview: true, z: 0, t: 0 });
    fireEvent.change(screen.getByLabelText("Rendered export extent"), { target: { value: "region" } });
    expect((await exportPNG())?.selection).toEqual({ x: 10, y: 20, width: 12, height: 8, z: 0, c: 0, t: 0, level: 0 });
    fireEvent.change(z, { target: { value: "2" } });
    expect(viewer).not.toHaveAttribute("data-result-overlay");
    expect(display.queryByRole("button", { name: "Undo Auto" })).toBeNull();
    expect(screen.queryByText(/Result overlay excluded/)).toBeNull();
    expect((await exportPNG())?.selection).toMatchObject({ x: 0, y: 0, width: 64, height: 48, z: 2 });
    expect(result.selection?.z).toBe(0);
  });

  it("returns from a result overlay to the requested projection on the working crop", async () => {
    const { bridge } = renderCroppedResult();
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay"));
    await openTool("View", "Display");
    fireEvent.change(screen.getByLabelText("Display scope"), { target: { value: "max" } });
    expect(viewer).not.toHaveAttribute("data-result-overlay");
    expect(screen.getByLabelText("Display scope")).toHaveValue("max");
    fireEvent.click(screen.getByText("Export rendered image"));
    const save = screen.getByRole("button", { name: "Export PNG…" });
    await waitFor(() => expect(save).toBeEnabled());
    await act(async () => fireEvent.click(save));
    expect(bridge.exportSourceView).toHaveBeenCalledWith(expect.objectContaining({
      view: expect.objectContaining({ overview: true, z: 0, t: 0, z_stop: 3, projection: "max" }),
    }));
  });

  it.each(["Z", "channel", "whole"])("returns from a measured crop to the requested analysis input on a %s change", async edit => {
    const { result } = renderCroppedResult();
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay", `${result.id}:${result.revision_hash}`));
    await openTool("Analyze", "Analyze");
    expect(viewer).toHaveAttribute("data-result-overlay");
    if (edit === "Z") {
      fireEvent.click(screen.getByText("Compare settings on regions", { selector: "summary" }));
      const field = screen.getByLabelText("Exploration ROI z");
      expect(field).toHaveValue("2");
      fireEvent.change(field, { target: { value: "3" } });
      fireEvent.blur(field);
      expect(field).toHaveValue("3");
      expect(screen.getByText("Z 3/3", { selector: ".workbench-status-grid span" })).toBeVisible();
    } else if (edit === "channel") {
      fireEvent.change(screen.getByLabelText("Segmentation input"), { target: { value: "1" } });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Whole image" }));
    }
    expect(viewer).not.toHaveAttribute("data-result-overlay");
    expect(screen.getByRole("button", { name: "Original image" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/Result on source/)).not.toBeInTheDocument();
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay", `${result.id}:${result.revision_hash}`));
  });

  it("reuses a different displayed region only on request and keeps the analysis channel", async () => {
    const { result } = renderCroppedResult();
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await openTool("Analyze", "Analyze");
    fireEvent.change(screen.getByLabelText("Segmentation input"), { target: { value: "1" } });
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay"));
    await openTool("Analyze", "Analyze");
    const scope = within(screen.getByRole("region", { name: "Analysis scope" }));
    expect(scope.getByText(/64 × 48 px/)).toBeVisible();
    fireEvent.click(scope.getByRole("button", { name: "Use result region" }));
    expect(scope.getByText(/12 × 8 px, 1 plane, X 10, Y 20/)).toBeVisible();
    expect(scope.getByText("Z 1/3")).toBeVisible();
    expect(screen.getByLabelText("Segmentation input")).toHaveValue("1");
    expect(viewer).not.toHaveAttribute("data-result-overlay");
    expect(result.selection?.c).toBe(0);
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay"));
    await openTool("Analyze", "Analyze");
    expect(screen.queryByRole("button", { name: "Use result region" })).toBeNull();
  });

  it("clears the previous image's saved plane before displaying another unlinked image", async () => {
    renderCroppedResult({ offline: true, z: 2, secondOffline: true });
    await selectHistoryResult();
    expect(await screen.findByAltText("Exact selected result revision")).toBeVisible();
    expect(screen.getByText("XY, Z 3, T 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Other source" }));
    expect(screen.queryByAltText("Exact selected result revision")).toBeNull();
    expect(screen.queryByText("XY, Z 3, T 1")).toBeNull();
    const second = screen.getByLabelText("Image viewer: Other source");
    expect(within(second).getByRole("button", { name: "Relink exact source" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Original image" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the original revision rows when a slower correction page finishes after navigating back", async () => {
    const study = structuredClone(snapshot);
    const parent = study.results[0];
    const child = { ...parent, id: "e".repeat(32), revision_hash: "f".repeat(64),
      kind: "corrected-labels", parent_id: parent.id, review: null };
    let finish!: () => void;
    const page = new Promise<void>(resolve => { finish = resolve; });
    const bridge = api({ getSnapshot: async () => structuredClone(study), execute: vi.fn(async (op, request) => {
      const target = request.result_id === child.id ? child : parent;
      if (op === "result") {
        if (target === child) await page;
        return resultPage(request, study.results, [{ label: 2, area: target === parent ? 817 : 431 }]);
      }
      if (op === "result_view") return resultView(target, "z", Number(request.index ?? 0));
      if (op === "correction_info") return correctionInfo(target);
      if (op === "correct_result") {
        study.results.push(child);
        return { result: child, measurements: [{ label: 2, area: 431 }] };
      }
      if (op === "select_result") return { result: child,
        selection: { id: parent.source_id, revision: 1, data: { result_id: child.id, revision_hash: child.revision_hash } } };
      return {};
    }) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    fireEvent.change(await screen.findByLabelText("Correction label"), { target: { value: "1" } });
    const remove = screen.getByRole("button", { name: "Delete selected label" });
    await waitFor(() => expect(remove).toBeEnabled());
    fireEvent.click(remove);
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("result", expect.objectContaining({ result_id: child.id })));
    await selectHistoryResult();
    await openTool("Analyze", "Analyze");
    const rows = () => screen.getByRole("grid", { name: "Measurements and object table" });
    await waitFor(() => expect(rows()).toHaveTextContent("817"));
    await act(async () => finish());
    expect(rows()).toHaveTextContent("817");
    expect(rows()).not.toHaveTextContent("431");
  });

  it("clears the measurement table with the overlay when Show source is pressed", async () => {
    renderCroppedResult();
    await openTool("Analyze", "Analyze");
    await selectHistoryResult();
    await screen.findByRole("grid", { name: "Measurements and object table" });
    expect(screen.getByRole("checkbox", { name: "Exclude border objects" }).closest("label")).toHaveAttribute("data-help-group", "side");
    fireEvent.click(screen.getByRole("button", { name: "Show source" }));
    expect(screen.queryByRole("grid", { name: "Measurements and object table" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Selected result workflow" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Segmentation input"), { target: { value: "1" } });
    expect(screen.queryByRole("grid", { name: "Measurements and object table" })).toBeNull();
  });

  it("finishes loading an already selected measurement plane when Statistics opens during the read", async () => {
    const study = structuredClone(snapshot);
    study.sources[0].source_kind = "native";
    const completed = study.results[0];
    completed.source_sha256 = study.sources[0].sha256;
    completed.selection = { x: 0, y: 0, width: 64, height: 48, t: 0, z: 0, c: 0, level: 0 };
    completed.arrays = { image: { shape: [48, 64], dtype: "float64" }, labels: { shape: [48, 64], dtype: "uint32" } };
    const plane = { axes: "YX", unit: "pixel", frame: "image",
      affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
    completed.geometry = plane;
    study.results = [];
    let finish!: () => void;
    const view = new Promise<void>(resolve => { finish = resolve; });
    const bridge = api({ getSnapshot: async () => structuredClone(study), execute: vi.fn(async (op, request) => {
      if (op === "run_recipe") {
        study.results = [completed];
        return { result: completed };
      }
      if (op === "result") return resultPage(request, study.results, [{ label: 1, area: 22 }]);
      if (op === "result_view") {
        await view;
        return { ...resultView(completed, "z", 0, [48, 64]), image: "data:image/png;base64,result#viewer-64x48", geometry: plane };
      }
      return {};
    }) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    const run = screen.getByRole("button", { name: "Run recipe" });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: completed.id })));
    await openTool("Results", "Population");
    await act(async () => finish());
    await waitFor(() => expect(screen.getByLabelText("Image viewer: Specimen"))
      .toHaveAttribute("data-result-overlay", `${completed.id}:${completed.revision_hash}`));
    expect(screen.getByRole("button", { name: "Results" })).toHaveAttribute("aria-pressed", "true");
    expect(vi.mocked(bridge.execute).mock.calls.filter(([op]) => op === "result_view")).toHaveLength(1);
  });

  it("keeps late recipe results in the first image history when the researcher moves to another image", async () => {
    const active = structuredClone(snapshot);
    const first = active.sources[0];
    const second = { ...first, id: "9".repeat(32), sha256: "8".repeat(64), name: "Other field" };
    active.sources.push(second);
    const completed = { ...active.results[0], source_sha256: first.sha256 };
    active.results = [];
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    const bridge = api({ getSnapshot: vi.fn(async () => structuredClone(active)), execute: vi.fn(async (operation, request) => {
      if (operation === "run_recipe") {
        await waiting;
        active.results = [completed];
        return { result: completed };
      }
      if (operation === "result") return resultPage(request, active.results, [{ label: 12, area: 22 }]);
      if (operation === "result_view") return resultView(completed);
      return {};
    }) });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await openTool("Analyze", "Analyze");
    const run = screen.getByRole("button", { name: "Run recipe" });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("run_recipe", expect.objectContaining({ source_id: first.id })));
    fireEvent.click(screen.getByRole("button", { name: "Other field" }));
    await screen.findByLabelText("Image viewer: Other field");
    await act(async () => finish());
    expect(bridge.execute).not.toHaveBeenCalledWith("result", expect.objectContaining({ result_id: completed.id }));
    expect(screen.queryByRole("grid", { name: "Measurements and object table" })).toBeNull();
    await openTool("Results", "Info");
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Specimen" }));
    await screen.findByLabelText("Image viewer: Specimen");
    await selectHistoryResult();
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("result", expect.objectContaining({ result_id: completed.id })));
  });

  it("lets the next image relink if the user switches during a slow result read", async () => {
    const { bridge } = renderCroppedResult({ secondOffline: true });
    const execute = bridge.execute;
    let resolve!: () => void;
    const gate = new Promise<void>(accept => { resolve = accept; });
    bridge.execute = vi.fn(async (operation, request, options) => {
      if (operation === "result") await gate;
      return execute(operation, request, options);
    });
    await selectHistoryResult();
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("result", expect.anything()));
    fireEvent.click(screen.getByRole("button", { name: "Other source" }));
    const viewer = await screen.findByLabelText("Image viewer: Other source");
    await act(async () => resolve());
    expect(within(viewer).getByRole("button", { name: "Relink exact source" })).toBeEnabled();
    expect(screen.queryByAltText("Exact selected result revision")).toBeNull();
  });

  it("flushes the linked image's pending range when switching to an offline source", async () => {
    const { bridge, source } = renderCroppedResult({ secondOffline: true });
    await openTool("View", "Display");
    const low = await screen.findByLabelText("Channel 1 low");
    await waitFor(() => expect(low).toHaveValue("0"));
    const next = screen.getByRole("button", { name: "Other source" });
    fireEvent.change(low, { target: { value: "7" } });
    fireEvent.keyDown(low, { key: "Enter" });
    fireEvent.click(next);
    expect(await screen.findByLabelText("Image viewer: Other source")).toBeVisible();
    await waitFor(() => expect(bridge.execute).toHaveBeenCalledWith("save_source_view", expect.objectContaining({
      source_id: source.id, source_sha256: source.sha256,
      state: expect.objectContaining({ channels: expect.arrayContaining([expect.objectContaining({ channel: 0, low: 7 })]) }),
    })));
  });

  it("shows the saved source plane and comparison records while a portable study needs relinking", async () => {
    const { bridge } = renderCroppedResult({ offline: true, z: 1 });
    await selectHistoryResult();
    await screen.findByAltText("Exact selected result revision");
    await openTool("Analyze", "Analyze");
    expect(screen.getByText("XY, Z 2, T 1")).toBeVisible();
    expect(screen.getByText("Z 2/3", { selector: ".workbench-status-grid span" })).toBeVisible();
    expect(screen.queryByText("Preview setting 1")).toBeNull();
    expect(screen.queryByRole("region", { name: "Recipe resources" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Whole image" })).toBeNull();
    expect(screen.getByRole("button", { name: "Relink exact source" })).toBeEnabled();
    fireEvent.click(screen.getByText("Saved comparisons"));
    expect(await screen.findByRole("button", { name: "Download JSON for comparison 44444444" })).toBeEnabled();
    expect(bridge.execute).not.toHaveBeenCalledWith("recipe_preflight", expect.anything());
  });

  it("keeps a verified 2D result on the source camera and removes it on source return", async () => {
    const { result } = renderCroppedResult();
    const viewer = await screen.findByLabelText("Image viewer: Specimen");
    await waitFor(() => expect(canvasContext.drawImage).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "Draw & measure" })).toBeEnabled();
    fireEvent.click(screen.getByText("Analysis region", { selector: "summary" }));
    const depth = screen.getByLabelText("Analysis depth");
    fireEvent.change(depth, { target: { value: "volume" } });
    expect(screen.getByLabelText("Z stop")).toHaveValue("3");
    expect(screen.queryByRole("button", { name: "Draw & measure" })).toBeNull();
    fireEvent.change(depth, { target: { value: "plane" } });
    expect(screen.getByRole("button", { name: "Draw & measure" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const camera = viewer.getAttribute("data-camera");
    await selectHistoryResult();
    await waitFor(() => expect(viewer).toHaveAttribute("data-result-overlay", `${result.id}:${result.revision_hash}`));
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search all tools" }), { target: { value: "Settings" } });
    fireEvent.click(screen.getByRole("button", { name: "Details & export" }));
    expect(screen.queryByRole("combobox", { name: "Search all tools" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Results tool" })).toHaveFocus();
    expect(viewer).toHaveAttribute("data-result-overlay", `${result.id}:${result.revision_hash}`);
    expect(viewer).toHaveAttribute("data-camera", camera);
    expect(screen.queryByAltText("Exact selected result revision")).toBeNull();
    expect(screen.getByText("Result on source, Z 1, T 1")).toBeVisible();
    await waitFor(() => expect(canvasContext.drawImage).toHaveBeenCalledWith(
      expect.objectContaining({ src: "data:image/png;base64,result#viewer-12x8" }),
      expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number)));
    fireEvent.click(screen.getByRole("button", { name: "Show source" }));
    expect(viewer).not.toHaveAttribute("data-result-overlay");
    expect(viewer).toHaveAttribute("data-camera", camera);
  });
  it("keeps the same source canvas and camera while a new exact 2D correction plane loads", async () => {
    const active = structuredClone(snapshot);
    const source = active.sources[0];
    source.source_kind = "native";
    const planeGeometry = { axes: "YX", unit: "pixel", frame: "image",
      affine: [[1, 0, 0, 10], [0, 1, 0, 20], [0, 0, 1, 0], [0, 0, 0, 1]] };
    const original = active.results[0];
    original.source_sha256 = source.sha256;
    original.selection = { x: 10, y: 20, width: 12, height: 8, z: 0, t: 0, c: 0, level: 0 };
    original.geometry = planeGeometry;
    original.arrays = { image: { shape: [8, 12], dtype: "float64" } };
    const child = {
      ...structuredClone(original),
      id: "e".repeat(32),
      kind: "corrected-labels",
      revision_hash: "f".repeat(64),
      parent_id: original.id,
      review: null,
    };
    active.results.push(child);
    let resolveChild!: (value: unknown) => void;
    const childView = new Promise((resolve) => { resolveChild = resolve; });
    const bridge = api({ getSnapshot: vi.fn().mockResolvedValue(active), execute: vi.fn(
      (operation: string, request: Record<string, unknown>) => {
        const target = request.result_id === child.id ? child : original;
        if (operation === "result") return Promise.resolve(resultPage(request, active.results));
        if (operation === "result_view") {
          if (target.id === child.id) return childView;
          return Promise.resolve({ ...resultView(target, "z", 0, [8, 12]),
            image: "data:image/png;base64,original#viewer-12x8", geometry: planeGeometry });
        }
        if (operation === "correction_info") return Promise.resolve({
          result_id: target.id,
          revision_hash: target.revision_hash,
          label_sha256: "1".repeat(64),
          shape: [8, 12],
          label_ids: [1],
          parent_id: target.parent_id ?? null,
          measurement_channels: [{ index: 0, name: "Raw 1", basis: "raw-source-channel-values" }],
          derived_measurement_arrays: null,
        });
        return Promise.resolve({});
      }),
    });
    // Flush the mocked snapshot and display settings before capturing the source.
    await act(async () => { render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />); });
    const viewer = screen.getByLabelText("Image viewer: Specimen");
    expect(viewer).toHaveAttribute("data-viewer-source", source.id);
    const images = within(screen.getByRole("heading", { name: /^Images(?: \(\d+\))?$/, level: 2 }).closest("aside")!);
    await act(async () => { fireEvent.click(images.getByRole("button", { name: /^Segmentation,/i })); });
    expect(viewer).toHaveAttribute("data-result-overlay", `${original.id}:${original.revision_hash}`);
    await openTool("Annotate", "Correction");
    const correction = within(screen.getByLabelText("Task groups").closest("aside")!);
    await waitFor(() => {
      expect(correction.getByText(/Label fingerprint/)).toBeInTheDocument();
      expect(viewer).toHaveAttribute("data-result-overlay", `${original.id}:${original.revision_hash}`);
    });
    const canvas = within(viewer).getByLabelText("Source image and bound annotations");
    fireEvent.click(within(viewer).getByRole("button", { name: "Zoom in" }));
    const camera = viewer.getAttribute("data-camera");

    await act(async () => {
      fireEvent.click(images.getByRole("button", { name: /Corrected segmentation/ }));
    });
    expect(bridge.execute).toHaveBeenCalledWith("result_view", {
      result_id: child.id, axis: "z", index: 0, labels: true,
    });
    expect(screen.getByText("Loading result…")).toBeVisible();
    expect(screen.getByLabelText("Image viewer: Specimen")).toBe(viewer);
    expect(screen.getByLabelText("Source image and bound annotations")).toBe(canvas);
    expect(viewer).toHaveAttribute("data-camera", camera);
    expect(viewer).not.toHaveAttribute("data-result-overlay");
    expect(screen.queryByAltText("Exact selected result revision")).not.toBeInTheDocument();

    await act(async () => {
      resolveChild({ ...resultView(child, "z", 0, [8, 12]),
        image: "data:image/png;base64,child#viewer-12x8", geometry: planeGeometry });
    });
    expect(viewer).toHaveAttribute("data-result-overlay", `${child.id}:${child.revision_hash}`);
    expect(screen.getByLabelText("Image viewer: Specimen")).toBe(viewer);
    expect(screen.getByLabelText("Source image and bound annotations")).toBe(canvas);
    expect(viewer).toHaveAttribute("data-camera", camera);
    expect(screen.queryByText("Loading result…")).not.toBeInTheDocument();
  });
  it("shows correction binding failures and clears an in-progress draft when the source changes", async () => {
    const second = structuredClone(snapshot.sources[0]);
    second.id = "f".repeat(32);
    second.name = "Other";
    const changed = structuredClone(snapshot);
    changed.sources.push(second);
    const bridge = api({
      getSnapshot: vi.fn().mockResolvedValue(changed),
      execute: vi.fn((operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({ image: "data:image/png;base64,view" });
        if (operation === "result")
          return Promise.resolve(resultPage(request, changed.results));
        if (operation === "result_view")
          return Promise.resolve(
            resultView(
              snapshot.results[0],
              (request.axis as "x" | "y" | "z") ?? "z",
              Number(request.index ?? 1),
            ),
          );
        if (operation === "correction_info")
          return Promise.reject(new Error("Exact revision is stale"));
        return Promise.resolve({});
      }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult();
    await openTool("Annotate", "Correction");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Exact revision is stale",
    );
    fireEvent.click(screen.getByRole("button", { name: "Other" }));
    expect(
      await screen.findByText("Select a segmentation result to edit its labels or ROIs."),
    ).toBeVisible();
  });
  it("persists immutable undo and redo selections with advancing cursor revisions", async () => {
    const revised = structuredClone(snapshot);
    revised.results.push({
      id: "e".repeat(32),
      source_id: "a".repeat(32),
      kind: "corrected-labels",
      created_at: "later",
      revision_hash: "f".repeat(64),
      object_count: 1,
      parent_id: "c".repeat(32),
    });
    revised.selections = [
      {
        id: "a".repeat(32),
        revision: 2,
        data: { result_id: "e".repeat(32), revision_hash: "f".repeat(64) },
      },
    ];
    let currentSnapshot = revised;
    const bridge = api({
      getSnapshot: vi.fn(() => Promise.resolve(currentSnapshot)),
      execute: vi.fn((operation: string, request: Record<string, unknown>) => {
        if (operation === "view")
          return Promise.resolve({ image: "data:image/png;base64,view" });
        if (operation === "result")
          return Promise.resolve(resultPage(request, revised.results));
        const target = revised.results.find(
          (item) => item.id === request.result_id,
        );
        if (operation === "result_view" && target)
          return Promise.resolve({
            ...resultView(
              target,
              (request.axis as "x" | "y" | "z") ?? "z",
              Number(request.index ?? 0),
            ),
          });
        if (operation === "correction_info" && target)
          return Promise.resolve({
            result_id: target.id,
            revision_hash: target.revision_hash,
            label_sha256: "1".repeat(64),
            shape: [3, 48, 64],
            label_ids: [1],
            parent_id: target.parent_id ?? null,
            measurement_channels: [
              { index: 0, name: "Raw 1", basis: "raw-source-channel-values" },
            ],
            derived_measurement_arrays: null,
          });
        if (operation === "select_result" && target) {
          const prior = currentSnapshot.selections[0];
          const selection = {
            id: revised.sources[0].id,
            revision: prior.revision + 1,
            data: { result_id: target.id, revision_hash: target.revision_hash },
          };
          currentSnapshot = { ...currentSnapshot, selections: [selection] };
          return Promise.resolve({ result: target, selection });
        }
        return Promise.resolve({});
      }),
    });
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    await selectHistoryResult(/Corrected segmentation/);
    await openTool("Annotate", "Correction");
    fireEvent.click(await screen.findByText("Undo revision"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith("select_result", {
        result_id: "c".repeat(32),
        revision_hash: "d".repeat(64),
        expected_revision: 2,
      }),
    );
    fireEvent.click(await screen.findByText("Redo revision"));
    await waitFor(() =>
      expect(bridge.execute).toHaveBeenCalledWith("select_result", {
        result_id: "e".repeat(32),
        revision_hash: "f".repeat(64),
        expected_revision: 3,
      }),
    );
  });

  it("opens an exact temporal frame from another source without leaving source and result state split", async () => {
    const secondSource = {
      ...snapshot.sources[0],
      id: "7".repeat(32),
      name: "Later frame",
      sha256: "8".repeat(64),
    };
    const first = {
      ...snapshot.results[0],
      arrays: {
        image: { shape: [3, 48, 64], dtype: "float64" },
        labels: { shape: [3, 48, 64], dtype: "uint32" },
      },
    };
    const second = {
      ...first,
      id: "9".repeat(32),
      source_id: secondSource.id,
      revision_hash: "a".repeat(64),
    };
    const changed: ResearchSnapshot = {
      ...snapshot,
      sources: [snapshot.sources[0], secondSource],
      results: [first, second],
    };
    const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
      if (operation === "view")
        return Promise.resolve({ image: "data:image/png;base64,source" });
      if (operation === "result") return Promise.resolve(resultPage(request, changed.results));
      if (operation === "result_view") {
        const target = changed.results.find((item) => item.id === request.result_id)!;
        return Promise.resolve(resultView(target));
      }
      return Promise.resolve({});
    });
    render(
      <ResearchWorkbench
        api={api({ getSnapshot: vi.fn().mockResolvedValue(changed), execute })}
        onBack={vi.fn()}
      />,
    );
    await openTool("Analyze", "Temporal");
    fireEvent.click(screen.getAllByText("Open")[1]);
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "result_view",
        expect.objectContaining({ result_id: second.id, axis: "z", labels: true }),
      ),
    );
    expect(await screen.findByAltText("Exact selected result revision")).toBeVisible();
    expect(screen.getByRole("button", { name: /Later frame/ })).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Later frame");
  });

  it("renders the modern Job Center with status, progress, and cancellation", async () => {
    const cancelJob = vi.fn().mockResolvedValue({});
    const jobsSnapshot: ResearchSnapshot = {
      ...snapshot,
      jobs: [
        {
          id: "job-running-12345678",
          operation: "run_recipe",
          request: {},
          request_key: "key-1",
          request_hash: "hash-1",
          state: "running",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          progress: 0.65,
          cancel_requested: false,
          result_ids: [],
          error: null,
        },
        {
          id: "job-queued-3456",
          operation: "run_recipe",
          request: {},
          request_key: "key-3",
          request_hash: "hash-3",
          state: "queued",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          progress: 0,
          cancel_requested: false,
          result_ids: [],
          error: null,
        },
        {
          id: "job-completed-abcdef01",
          operation: "classical_run",
          request: {},
          request_key: "key-2",
          request_hash: "hash-2",
          state: "succeeded",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          progress: 1,
          cancel_requested: false,
          result_ids: ["res-1"],
          error: null,
        },
      ],
    };
    render(
      <ResearchWorkbench
        api={api({ getSnapshot: vi.fn().mockResolvedValue(jobsSnapshot), cancelJob })}
        onBack={vi.fn()}
      />,
    );
    // Active jobs badge is rendered in the footer
    const jobsTrigger = await screen.findByRole("button", { name: /Jobs/ });
    expect(jobsTrigger).toHaveTextContent("2");

    // Open Job Center
    fireEvent.click(jobsTrigger);
    const jobCenter = await screen.findByRole("region", { name: "Job center" });
    expect(jobCenter).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Job Center" })).toBeInTheDocument();

    // Show useful operation labels while keeping exact IDs in the cancel request.
    expect(within(jobCenter).getAllByText("Analysis")).toHaveLength(2);
    expect(screen.getByText("Queued")).toBeInTheDocument();
    expect(screen.getByText("Classical segmentation")).toBeInTheDocument();
    expect(screen.queryByText("#job-runn")).not.toBeInTheDocument();
    expect(screen.queryByText("#job-comp")).not.toBeInTheDocument();

    // Check progress bar for running job
    expect(screen.getByText("65%")).toBeInTheDocument();
    const progressBar = screen.getByRole("progressbar");
    expect(progressBar).toHaveAttribute("aria-valuenow", "65");

    // Cancel the running job
    const running = progressBar.closest("li")!;
    const cancelButton = within(running).getByRole("button", { name: /Cancel/ });
    fireEvent.click(cancelButton);
    expect(cancelJob).toHaveBeenCalledWith("job-running-12345678");

    expect(jobsTrigger).toHaveAttribute("aria-expanded", "true");
    expect(jobsTrigger.getAttribute("aria-controls")).toBe(jobCenter.id);
    const close = screen.getByRole("button", { name: "Close Job Center" });
    close.focus();
    fireEvent.keyDown(close, { key: "Escape" });
    expect(jobsTrigger).toHaveFocus();
    expect(jobsTrigger).toHaveAttribute("aria-expanded", "false");
    expect(jobCenter).not.toBeInTheDocument();
    fireEvent.click(jobsTrigger);
    fireEvent.click(screen.getByRole("button", { name: "Close Job Center" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Job center" })).not.toBeInTheDocument());
  });

  it("opens File from the keyboard, travels between commands and restores focus", async () => {
    render(<ResearchWorkbench api={api()} onBack={vi.fn()} />);
    const trigger = await screen.findByText("File");
    const menu = trigger.closest("details")!;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(menu.open).toBe(true);
    const first = within(menu).getByRole("button", { name: "Open study" });
    const last = within(menu).getByRole("button", { name: "Model Zoo…" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Home" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Escape" });
    expect(menu.open).toBe(false);
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(menu.open).toBe(false);
  });

  it("exposes task headers and analysis controls to keyboard focus", async () => {
    const desktop = api();
    const { container } = render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Specimen");

    // Verify the inspector and sticky tools header exist
    const inspector = container.querySelector(".research-inspector");
    expect(inspector).toBeInTheDocument();
    const toolsHeader = container.querySelector(".workbench-tools");
    expect(toolsHeader).toBeInTheDocument();

    // Verify task group buttons are present and keyboard accessible
    const analyzeGroup = screen.getByRole("button", { name: "Analyze" });
    expect(analyzeGroup).toBeInTheDocument();

    analyzeGroup.focus();
    expect(analyzeGroup).toHaveFocus();
    fireEvent.click(analyzeGroup);
    expect(analyzeGroup).toHaveAttribute("aria-pressed", "true");

    // Open Analyze tool dropdown
    const toolSelect = await screen.findByRole("combobox", { name: "Analyze tool" });
    expect(toolSelect).toBeInTheDocument();
    toolSelect.focus();
    expect(toolSelect).toHaveFocus();

    // Verify analysis scope control buttons are reachable and interactive
    const wholeImageBtn = screen.getByRole("button", { name: "Whole image" });
    expect(wholeImageBtn).toBeInTheDocument();
    wholeImageBtn.focus();
    expect(wholeImageBtn).toHaveFocus();
    fireEvent.click(wholeImageBtn);

    const drawRegionBtn = screen.getByRole("button", { name: "Region" });
    expect(drawRegionBtn).toBeInTheDocument();
    drawRegionBtn.focus();
    expect(drawRegionBtn).toHaveFocus();
  });

  it("preserves both fitted and manual viewer camera across Focus workflow and Show image", async () => {
    const desktop = api();
    const { container } = await act(async () => render(<ResearchWorkbench api={desktop} onBack={vi.fn()} />));
    const camera = () => JSON.parse(screen.getByLabelText("Image viewer: Specimen").getAttribute("data-camera")!);
    const fittedBefore = camera();
    await openAdvancedTool("Workflow builder");
    const stage = container.querySelector<HTMLElement>("#research-image-stage")!;
    expect(stage).not.toHaveAttribute("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Focus workflow" }));
    expect(stage).toHaveAttribute("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Show image" }));
    expect(stage).not.toHaveAttribute("hidden");
    expect(camera()).toEqual(fittedBefore);

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const manualCamera = camera();
    expect(manualCamera.scale).toBeGreaterThan(fittedBefore.scale);
    fireEvent.click(screen.getByRole("button", { name: "Focus workflow" }));
    expect(stage).toHaveAttribute("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Show image" }));
    expect(stage).not.toHaveAttribute("hidden");
    expect(camera()).toEqual(manualCamera);
  });
});
