// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResearchWorkflowPanel, type ResearchWorkflowPanelProps } from "./ResearchWorkflowPanel";
import { workflowFromRecipe, type WorkflowDefinition, type WorkflowRecord } from "./workflow-editor";
import type { ResearchBatchReceipt, ResearchBatchTask, ResearchDesktopApi, ResearchJob, ResearchRecipe, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
const source: ResearchSource = { id: "1".repeat(32), sha256: "a".repeat(64), name: "Research field.tif", metadata: { dimensions: { x: 32, y: 32, c: 1, z: 1, t: 1 }, axes: "YX" } };
const selection: ResearchSelection = { x: 0, y: 0, width: 32, height: 32, c: 0, z: 0, t: 0, level: 0 };
const recipe: ResearchRecipe = { steps: [{ op: "gaussian", sigma: .5 }], segmentation: { method: "components", threshold: 100, min_size: 2, polarity: "bright", exclude_border: false }, measurement_channels: [0], gates: [], working_bytes: 512 * 1024 ** 2 };
const result: ResearchResult = { id: "2".repeat(32), source_id: source.id, source_sha256: source.sha256, revision_hash: "b".repeat(64), object_count: 12, kind: "segmentation", created_at: "2026-10-03", selection };
const hash = "c".repeat(64), runId = "3".repeat(32);
function setup(overrides: Partial<ResearchWorkflowPanelProps> = {}, custom?: (operation: string, request: Record<string, unknown>, normal: () => unknown) => unknown) {
  let record: WorkflowRecord | null = null, state = "waiting_review";
  const receipt = () => ({ id: runId, data: { result_id: result.id, revision_hash: result.revision_hash, workflow_id: record!.id, workflow_revision: record!.revision, definition_sha256: hash, source_id: source.id, source_sha256: source.sha256, selection, population: null } });
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    const normal = () => {
      if (operation === "workflow_list") return { workflows: record ? [record] : [] };
      if (operation === "workflow_validate") return { definition: request.definition, definition_sha256: hash };
      if (operation === "workflow_save") { record = { id: String(request.workflow_id), revision: Number(request.expected_revision) + 1, data: { definition: request.definition as WorkflowDefinition, definition_sha256: hash } }; return { workflow: record }; }
      if (operation === "workflow_get") return { workflow: record };
      if (operation === "workflow_preflight") return { ...request, metrics: [{ id: "measure", unit: "pixel^2" }, { id: "voxel_count", unit: "pixel" }] };
      if (operation === "workflow_preview") return { workflow: { id: record!.id, revision: record!.revision, definition_sha256: hash }, target_node_id: request.target_node_id, image: "data:image/png;base64,cHJldmlldw==", object_count: 12 };
      if (operation === "workflow_run") return { result, run: receipt() };
      if (operation === "workflow_status") return { run: receipt(), state, workflow_outdated: false };
      throw new Error("Unexpected operation " + operation);
    };
    return custom ? custom(operation, request, normal) : normal();
  });
  const desktopApi = { execute, reviewResult: vi.fn(async () => { state = "reviewed"; }), getSnapshot: vi.fn(async () => ({ results: [result] })), cancelJob: vi.fn(async () => undefined) } as unknown as ResearchDesktopApi;
  const props: ResearchWorkflowPanelProps = { api: desktopApi, source, sources: [source], selection, recipe, active: true, jobs: [], busy: false, displayedResult: null,
    onBusyChange: vi.fn(), onPreview: vi.fn(), onResult: vi.fn(), onReview: vi.fn(), onExport: vi.fn(), onRefresh: vi.fn(), ...overrides };
  const view = render(<ResearchWorkflowPanel {...props} />);
  return { ...view, props, execute, desktopApi, getRecord: () => record, receipt, setRecord: (value: WorkflowRecord) => { record = value; } };
}
async function save() {
  fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
  await screen.findByText("Saved revision 1.");
  await waitFor(() => expect(screen.getByRole("button", { name: "Run workflow" })).toBeEnabled());
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("distinguishes derived RGB from raw channels while editing an existing recipe", async () => {
  setup();
  fireEvent.change(screen.getByLabelText("Workflow input interpretation"), { target: { value: "rgb_intensity" } });
  expect(screen.getByRole("button", { name: "Clear raw channels" })).toBeVisible();
  const measure = screen.getByRole("button", { name: "Select Measure RGB intensity" });
  fireEvent.click(measure);
  expect(screen.getByText(/Clear the raw channel selection/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear raw channels" }));
  expect(screen.queryByText(/Clear the raw channel selection/)).not.toBeInTheDocument();
  expect(screen.getByText(/weighted RGB intensity/)).toBeVisible();
  expect(screen.queryByRole("group", { name: "Raw measurement channels" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Select Source image" }));
  fireEvent.change(screen.getByLabelText("Workflow input interpretation"), { target: { value: "native" } });
  fireEvent.click(screen.getByRole("button", { name: "Select Measure raw pixels" }));
  expect(screen.getByRole("checkbox", { name: "Channel 1" })).not.toBeChecked();
});
it("uses the workspace source selection for batch preflight and submission", async () => {
  const other = { ...source, id: "4".repeat(32), sha256: "e".repeat(64), name: "Second field.tif" };
  const changed = vi.fn();
  const { props, execute, desktopApi } = setup({ sources: [source, other], selectedSourceIds: [other.id], onSelectedSourceIdsChange: changed });
  desktopApi.submitBatch = vi.fn(async () => ({ batch_id: "5".repeat(32), jobs: [] }));
  desktopApi.runBatchJob = vi.fn();
  await save();
  execute.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Check and run batch" }));
  await waitFor(() => expect(desktopApi.submitBatch).toHaveBeenCalledTimes(1));
  expect(desktopApi.submitBatch).toHaveBeenCalledWith([expect.objectContaining({
    source: { id: other.id, sha256: other.sha256 }, request: expect.objectContaining({ source_id: other.id, source_sha256: other.sha256 }),
  })]);
  expect(execute.mock.calls.filter(([operation]) => operation === "workflow_preflight").map(([, request]) => request.source_id)).toEqual([other.id]);
  await waitFor(() => expect(screen.getByRole("button", { name: "Check and run batch" })).toBeEnabled());
  fireEvent.click(screen.getByRole("checkbox", { name: source.name }));
  expect(changed).toHaveBeenCalledWith([other.id, source.id]);
  expect(props.onResult).not.toHaveBeenCalled();
});

it("does not submit a batch after workspace selection changes during preflight", async () => {
  const other = { ...source, id: "4".repeat(32), name: "Second field.tif" };
  let finish: (() => void) | undefined;
  const { props, rerender, desktopApi } = setup({ sources: [source, other], selectedSourceIds: [other.id] }, (operation, request, normal) => {
    if (operation === "workflow_preflight" && request.source_id === other.id)
      return new Promise((resolve) => { finish = () => resolve(normal()); });
    return normal();
  });
  desktopApi.submitBatch = vi.fn(async () => ({ batch_id: "5".repeat(32), jobs: [] }));
  desktopApi.runBatchJob = vi.fn();
  await save();
  fireEvent.click(screen.getByRole("button", { name: "Check and run batch" }));
  await waitFor(() => expect(finish).toBeDefined());
  rerender(<ResearchWorkflowPanel {...props} selectedSourceIds={[source.id]} />);
  finish!();
  await waitFor(() => expect(screen.getByRole("button", { name: "Check and run batch" })).toBeEnabled());
  expect(desktopApi.submitBatch).not.toHaveBeenCalled();
});
describe("Visual workflow interaction and bindings", () => {
  it("saves exact graph identity and previews only the selected prefix", async () => {
    const { execute, props } = setup(); await save();
    fireEvent.click(screen.getByRole("button", { name: "Select gaussian" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview through this step" }));
    await waitFor(() => expect(props.onPreview).toHaveBeenCalledWith("data:image/png;base64,cHJldmlldw=="));
    expect(execute).toHaveBeenCalledWith("workflow_preview", expect.objectContaining({ source_id: source.id, source_sha256: source.sha256, selection, target_node_id: "process-0", workflow_revision: 1, definition_sha256: hash }));
    fireEvent.change(screen.getByLabelText("Workflow sigma"), { target: { value: "2" } });
    expect(screen.getByText(/Previous preview is outdated/)).toBeInTheDocument();
  });
  it("retains invalid numeric text across node/source changes and restores with Escape", async () => {
    const { rerender, props, execute } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Select gaussian" }));
    fireEvent.change(screen.getByLabelText("Workflow sigma"), { target: { value: "Infinity" } });
    expect(screen.getByRole("button", { name: "Save workflow" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Select Source image" }));
    rerender(<ResearchWorkflowPanel {...props} source={{ ...source, id: "4".repeat(32), name: "Another field.tif" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Select gaussian" }));
    expect(screen.getByLabelText("Workflow sigma")).toHaveValue("Infinity");
    expect(execute).not.toHaveBeenCalledWith("workflow_save", expect.anything());
    fireEvent.keyDown(screen.getByLabelText("Workflow sigma"), { key: "Escape" });
    expect(screen.getByLabelText("Workflow sigma")).toHaveValue("0.5");
    expect(screen.getByRole("button", { name: "Save workflow" })).toBeEnabled();
  });
  it("requires exact displayed result for manual review and invalidates previous executions on edit", async () => {
    const { props, rerender, desktopApi } = setup(); await save();
    fireEvent.click(screen.getByRole("button", { name: "Run workflow" }));
    await screen.findByText("12 objects, review required");
    expect(desktopApi.reviewResult).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Mark reviewed" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Export reviewed result" })).toBeDisabled();
    rerender(<ResearchWorkflowPanel {...props} displayedResult={result} />);
    fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
    await waitFor(() => expect(desktopApi.reviewResult).toHaveBeenCalledWith(result.id, result.revision_hash, "reviewed"));
    await screen.findByText("12 objects, reviewed");
    expect(screen.getByRole("button", { name: "Mark reviewed" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Select Human review" })).toHaveTextContent("Reviewed");
    expect(screen.getByText(/Intensity measurements use the original channels/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Export reviewed result" }));
    await waitFor(() => expect(props.onExport).toHaveBeenCalledWith(result, runId));
    fireEvent.change(screen.getByLabelText("Workflow name"), { target: { value: "Changed chain" } });
    expect(screen.getByText(/Parameters or image scope changed since execution/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export reviewed result" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run workflow" })).toBeDisabled();
  });
  it("ignores a delayed preview after the exact source scope changes", async () => {
    let complete: ((value: unknown) => void) | undefined;
    const { props, rerender } = setup({}, (op, _request, normal) => op === "workflow_preview" ? new Promise((resolve) => { complete = resolve; }) : normal()); await save();
    fireEvent.click(screen.getByRole("button", { name: "Preview through this step" }));
    await waitFor(() => expect(complete).toBeDefined());
    rerender(<ResearchWorkflowPanel {...props} selection={{ ...selection, x: 1, width: 31 }} />);
    complete!({ workflow: { id: "5".repeat(32), revision: 1, definition_sha256: hash }, target_node_id: "source", image: "stale" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save revision" })).toBeEnabled());
    expect(props.onPreview).not.toHaveBeenCalled();
  });
  it("surfaces revision conflicts and mismatched preview identities without claiming success", async () => {
    const { execute } = setup({}, (op, _request, normal) => {
      if (op === "workflow_save") throw new Error("Workflow revision conflict; reload before saving."); return normal();
    });
    fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
    await screen.findByText(/Workflow revision conflict/);
    expect(screen.getByRole("button", { name: "Run workflow" })).toBeDisabled();
    expect(execute).toHaveBeenCalledWith("workflow_save", expect.objectContaining({ expected_revision: 0 }));
  });
  it("reconnects process nodes and explains incompatible link types", async () => {
    setup();
    fireEvent.change(screen.getByLabelText("Add workflow processing"), { target: { value: "median" } });
    fireEvent.change(screen.getByLabelText("Connect processing input after"), { target: { value: "measure" } });
    await screen.findByText(/Measurements and review cannot feed an image input/);
    fireEvent.change(screen.getByLabelText("Connect processing input after"), { target: { value: "source" } });
    const labels = [...screen.getByRole("list", { name: "Connected workflow nodes" }).querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
    expect(labels.slice(0, 3)).toEqual(["Select Source image", "Select median", "Select gaussian"]);
  });
  it("resolves filter units from preflight and preserves inverted drafts until both bounds are valid", async () => {
    const { execute } = setup(); await save();
    fireEvent.click(screen.getByRole("button", { name: "Population filter" }));
    await screen.findByText("Exact unit: pixel^2");
    fireEvent.click(screen.getByRole("button", { name: "Add range" }));
    fireEvent.change(screen.getByLabelText("Workflow population maximum 1"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Workflow population minimum 1"), { target: { value: "20" } });
    expect(screen.getByRole("button", { name: "Save revision" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Workflow population maximum 1"), { target: { value: "30" } });
    expect(screen.getByRole("button", { name: "Save revision" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Save revision" }));
    await screen.findByText("Saved revision 2.");
    const last = execute.mock.calls.filter(([op]) => op === "workflow_save").at(-1)![1].definition as WorkflowDefinition;
    expect(last.nodes.find((node) => node.type === "population")?.settings.filters).toEqual([{ metric: "measure", unit: "pixel^2", min: 20, max: 30 }]);
  });
  it("rejects reference-bound recipes visibly and names segmentation defaults", async () => {
    const { props, rerender } = setup({ recipe: { ...recipe, references: { flatfield: { source_id: source.id, selection } } } });
    expect(screen.getByRole("button", { name: "Save workflow" })).toBeDisabled();
    expect(screen.getByText(/uses reference images/)).toBeInTheDocument();
    rerender(<ResearchWorkflowPanel {...props} recipe={{ ...recipe, segmentation: null }} />);
    expect(screen.getByRole("button", { name: "Start object workflow" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start object workflow" }));
    expect(screen.getByText(/Otsu threshold/)).toBeInTheDocument();
  });
  it("restores an exact durable execution using the real nested task request shape", async () => {
    const { props, rerender, getRecord, receipt } = setup(); await save();
    const record = getRecord()!;
    const job: ResearchJob = { id: runId, operation: "workflow_run", request: { source_id: source.id, task_request: { source_id: source.id, source_sha256: source.sha256, selection, workflow_id: record.id, workflow_revision: record.revision, definition_sha256: hash }, workflow_context: receipt().data },
      request_key: "loci-batch:" + "d".repeat(32) + ":initial:" + "e".repeat(8), request_hash: hash, state: "succeeded", created_at: "", updated_at: "", progress: 1, cancel_requested: false, result_ids: [result.id], error: null };
    rerender(<ResearchWorkflowPanel {...props} jobs={[job]} />);
    await screen.findByText("12 objects, review required");
    expect(screen.getByRole("button", { name: "Mark reviewed" })).toBeDisabled();
  });
  it("accepts fractional calibrated minimum area without integer coercion", async () => {
    const { execute } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Select Segment objects" }));
    fireEvent.change(screen.getByLabelText("Workflow min size"), { target: { value: "0.5" } });
    await save();
    const definition = execute.mock.calls.find(([op]) => op === "workflow_save")![1].definition as WorkflowDefinition;
    expect(definition.nodes.find((node) => node.type === "segment")?.settings.min_size).toBe(.5);
  });
  it("accepts canonical multi-filter ordering while preserving exact metric values", async () => {
    const { execute } = setup({}, (op, request, normal) => {
      if (op === "workflow_validate") {
        const definition = structuredClone(request.definition as WorkflowDefinition);
        const population = definition.nodes.find((node) => node.type === "population");
        if (population) (population.settings.filters as Array<{ metric: string }>).sort((a, b) => a.metric.localeCompare(b.metric));
        return { definition, definition_sha256: hash };
      }
      return normal();
    }); await save();
    fireEvent.click(screen.getByRole("button", { name: "Population filter" }));
    await screen.findByText("Exact unit: pixel^2");
    fireEvent.change(screen.getByLabelText("Workflow population metric"), { target: { value: "voxel_count" } });
    fireEvent.click(screen.getByRole("button", { name: "Add range" }));
    fireEvent.change(screen.getByLabelText("Workflow population metric"), { target: { value: "measure" } });
    fireEvent.click(screen.getByRole("button", { name: "Add range" }));
    fireEvent.click(screen.getByRole("button", { name: "Save revision" }));
    await screen.findByText("Saved revision 2.");
    const definition = execute.mock.calls.filter(([op]) => op === "workflow_save").at(-1)![1].definition as WorkflowDefinition;
    expect(definition.nodes.find((node) => node.type === "population")?.settings.filters).toEqual([{ metric: "measure", unit: "pixel^2", min: 0 }, { metric: "voxel_count", unit: "pixel", min: 0 }]);
    expect(screen.getByRole("button", { name: "Run workflow" })).toBeEnabled();
  });
  it("preflights every exact batch source before submitting any job", async () => {
    const other = { ...source, id: "4".repeat(32), sha256: "d".repeat(64), name: "Another field.tif" };
    const { desktopApi, props, rerender, execute } = setup({ sources: [source, other] }, (op, request, normal) => {
      if (op === "workflow_preflight" && request.source_id === other.id) throw new Error("Selected crop exceeds this source dimensions.");
      return normal();
    });
    desktopApi.submitBatch = vi.fn(async () => { throw new Error("Must not submit"); });
    desktopApi.runBatchJob = vi.fn();
    rerender(<ResearchWorkflowPanel {...props} />);
    await save();
    fireEvent.click(screen.getByLabelText("Another field.tif"));
    fireEvent.click(screen.getByRole("button", { name: "Check and run batch" }));
    await screen.findByText("Selected crop exceeds this source dimensions.");
    expect(execute).toHaveBeenCalledWith("workflow_preflight", expect.objectContaining({ source_id: other.id, source_sha256: other.sha256, selection }));
    expect(desktopApi.submitBatch).not.toHaveBeenCalled();
    expect(desktopApi.runBatchJob).not.toHaveBeenCalled();
  });
  it("runs submitted batch jobs from the real nested task request and retains failure state", async () => {
    const { desktopApi, props, rerender, receipt, getRecord } = setup();
    const batchId = "d".repeat(32);
    desktopApi.submitBatch = vi.fn(async (tasks: ResearchBatchTask[]) => ({ batch_id: batchId, jobs: tasks.map((task): ResearchJob => ({ id: runId, operation: task.operation, request: { source_id: task.source.id, task_request: task.request, workflow_context: receipt().data }, request_key: "loci-batch:" + batchId + ":initial:abcdef", request_hash: hash, state: "queued", created_at: "", updated_at: "", progress: 0, cancel_requested: false, result_ids: [], error: null })) }));
    desktopApi.runBatchJob = vi.fn(async () => ({ result, run: receipt() }));
    rerender(<ResearchWorkflowPanel {...props} />);
    await save();
    fireEvent.click(screen.getByRole("button", { name: "Check and run batch" }));
    await screen.findByText("12 objects, review required");
    expect(desktopApi.runBatchJob).toHaveBeenCalledWith(batchId, runId);
    expect(desktopApi.submitBatch).toHaveBeenCalledWith([{ operation: "workflow_run", source: { id: source.id, sha256: source.sha256 }, request: { workflow_id: getRecord()!.id, workflow_revision: 1, definition_sha256: hash, source_id: source.id, source_sha256: source.sha256, selection } }]);
    expect(desktopApi.reviewResult).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Use current recipe" }));
    expect(screen.queryByRole("button", { name: "Resume batch" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry failed batch" })).not.toBeInTheDocument();
  });
  it("cancels only the selected durable batch, preserving other batches and individual runs", async () => {
    const { props, rerender, getRecord, desktopApi, receipt } = setup();
    desktopApi.submitBatch = vi.fn();
    await save();
    const record = getRecord()!;
    const previousBatch = "d".repeat(32), selectedBatch = "e".repeat(32);
    const job = (id: string, requestKey: string, state: "queued" | "running"): ResearchJob => ({
      id, operation: "workflow_run", request: { source_id: source.id, task_request: {
        source_id: source.id, source_sha256: source.sha256, selection, workflow_id: record.id,
        workflow_revision: record.revision, definition_sha256: hash,
      }, workflow_context: receipt().data }, request_key: requestKey, request_hash: hash, state,
      created_at: "", updated_at: "", progress: 0, cancel_requested: false, result_ids: [], error: null,
    });
    const unrelated = job("4".repeat(32), "loci-batch:" + previousBatch + ":initial:00001", "queued");
    const selected = job("5".repeat(32), "loci-batch:" + selectedBatch + ":initial:00002", "running");
    const individual = job("6".repeat(32), "individual-run", "queued");
    const malformed = job("7".repeat(32), "loci-batch:" + selectedBatch + ":initial:bad", "queued");
    const unknownPhase = job("8".repeat(32), "loci-batch:" + selectedBatch + ":other:00003", "queued");
    rerender(<ResearchWorkflowPanel {...props} jobs={[unrelated, selected, individual, malformed, unknownPhase]} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel batch" }));
    await waitFor(() => expect(desktopApi.cancelJob).toHaveBeenCalledWith(selected.id));
    expect(desktopApi.cancelJob).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Resume batch" })).toBeInTheDocument();
    rerender(<ResearchWorkflowPanel {...props} jobs={[individual, malformed, unknownPhase]} />);
    expect(screen.getByRole("button", { name: "Cancel batch" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Resume batch" })).not.toBeInTheDocument();
  });
  it("opens another workflow without recovering the previous local batch", async () => {
    const other: WorkflowRecord = { id: "f".repeat(32), revision: 1, data: { definition: { ...workflowFromRecipe(recipe), name: "Other workflow" }, definition_sha256: hash } };
    const { props, rerender, desktopApi, receipt, getRecord } = setup({}, (op, request, normal) =>
      op === "workflow_list" ? { workflows: [other] } : op === "workflow_get" && request.workflow_id === other.id ? { workflow: other } : normal());
    const previousBatch = "d".repeat(32), nextBatch = "e".repeat(32);
    desktopApi.submitBatch = vi.fn(async (tasks: ResearchBatchTask[]) => ({ batch_id: previousBatch, jobs: tasks.map((task): ResearchJob => ({
      id: runId, operation: task.operation, request: { source_id: source.id, task_request: task.request }, request_key: "loci-batch:" + previousBatch + ":initial:00000",
      request_hash: hash, state: "queued", created_at: "", updated_at: "", progress: 0, cancel_requested: false, result_ids: [], error: null,
    })) }));
    desktopApi.runBatchJob = vi.fn(async () => ({ result, run: receipt() }));
    desktopApi.resumeBatch = vi.fn(async () => ({ batch_id: nextBatch, jobs: [] }));
    desktopApi.retryBatch = vi.fn(async () => ({ batch_id: nextBatch, jobs: [] }));
    await save();
    const previous = getRecord()!;
    fireEvent.click(screen.getByRole("button", { name: "Check and run batch" }));
    await screen.findByText("Batch requests retained. Follow Jobs for exact status and recovery.");
    const job = (record: WorkflowRecord, batchId: string): ResearchJob => ({
      id: record.id, operation: "workflow_run", request: { source_id: source.id, task_request: { workflow_id: record.id } },
      request_key: "loci-batch:" + batchId + ":initial:00000", request_hash: hash, state: "interrupted", created_at: "", updated_at: "", progress: 0, cancel_requested: false, result_ids: [], error: null,
    });
    rerender(<ResearchWorkflowPanel {...props} jobs={[job(previous, previousBatch), job(other, nextBatch)]} />);
    fireEvent.change(screen.getByLabelText("Saved workflow"), { target: { value: other.id } });
    fireEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    await screen.findByText("Opened revision 1.");
    fireEvent.click(screen.getByRole("button", { name: "Resume batch" }));
    await waitFor(() => expect(desktopApi.resumeBatch).toHaveBeenCalledWith(nextBatch));
    expect(desktopApi.resumeBatch).not.toHaveBeenCalledWith(previousBatch);
  });

  it("does not adopt a late preview after hiding and reopening the same workflow", async () => {
    let complete: ((value: unknown) => void) | undefined;
    const { props, rerender, getRecord } = setup({}, (op, _request, normal) => op === "workflow_preview" ? new Promise((resolve) => { complete = resolve; }) : normal()); await save();
    fireEvent.click(screen.getByRole("button", { name: "Preview through this step" }));
    await waitFor(() => expect(complete).toBeDefined());
    rerender(<ResearchWorkflowPanel {...props} active={false} />);
    rerender(<ResearchWorkflowPanel {...props} active />);
    complete!({ workflow: { id: getRecord()!.id, revision: 1, definition_sha256: hash }, target_node_id: "source", image: "stale" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save revision" })).toBeEnabled());
    expect(props.onPreview).not.toHaveBeenCalled();
  });

});

it("retains exact population counts and keeps the full membership fingerprint in a closed record", async () => {
  const membership = "d".repeat(64);
  setup({}, (operation, _request, normal) => {
    const output = normal();
    if (operation !== "workflow_run") return output;
    const run = output as { result: ResearchResult; run: { data: Record<string, unknown> } };
    return { ...run, run: { ...run.run, data: { ...run.run.data, population: {
      filtered_count: 3, total_count: 12, membership_sha256: membership, query_sha256: "e".repeat(64),
    } } } };
  });
  fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Run workflow" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Run workflow" }));
  expect(await screen.findByText("3 of 12 objects match.")).toBeVisible();
  const inspection = screen.getByRole("region", { name: "Workflow execution result" });
  expect(inspection).toHaveTextContent("objects.csv keeps all objects");
  expect(inspection).toHaveTextContent("selected_measurements.csv contains the matches");
  expect(inspection).toHaveTextContent("segmentation image includes preprocessing");
  const fingerprint = screen.getByText(membership);
  expect(fingerprint).not.toBeVisible();
  fireEvent.click(screen.getByText("Technical record"));
  expect(fingerprint).toBeVisible();
});

it("keeps scoped workflow actions outside the body scroller and focuses an invalid field", async () => {
  const { container, execute } = setup();
  const footer = screen.getByRole("group", { name: "Workflow actions and status" });
  expect(container.querySelector(".workflow-body")?.contains(footer)).toBe(false);
  expect(footer).toContainElement(screen.getByRole("button", { name: "Run workflow" }));
  expect(screen.queryByText("Analysis chain")).not.toBeInTheDocument();
  const sourceStep = screen.getByRole("button", { name: "Select Source image" });
  sourceStep.focus(); fireEvent.keyDown(sourceStep, { key: "ArrowRight" });
  expect(screen.getByRole("button", { name: "Select gaussian" })).toHaveFocus();
  fireEvent.change(screen.getByLabelText("Workflow sigma"), { target: { value: "" } });
  fireEvent.click(sourceStep);
  fireEvent.click(screen.getByRole("button", { name: "Go to sigma" }));
  expect(screen.getByLabelText("Workflow sigma")).toHaveFocus();
  expect(screen.getByLabelText("Workflow sigma")).toHaveValue("");
  for (const name of ["Save workflow", "Check workflow", "Preview through this step", "Run workflow"])
    expect(screen.getByRole("button", { name })).toBeDisabled();
  expect(execute).not.toHaveBeenCalledWith("workflow_run", expect.anything());
});

it("refuses an invalid current recipe import while preserving independently saved workflow execution", async () => {
  const { props, rerender, execute } = setup(); await save();
  rerender(<ResearchWorkflowPanel {...props} configurationValid={false} />);
  const importRecipe = screen.getByRole("button", { name: "Use current recipe" });
  expect(importRecipe).toBeDisabled();
  expect(screen.getByText(/Finish or restore the current recipe/)).toBeVisible();
  fireEvent.click(importRecipe);
  expect(screen.getByRole("button", { name: "Run workflow" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Run workflow" }));
  await waitFor(() => expect(execute).toHaveBeenCalledWith("workflow_run", expect.objectContaining({ workflow_revision: 1 })));
});

it("refuses an initially invalid recipe-derived draft until explicit valid import", async () => {
  const { props, rerender, execute } = setup({ configurationValid: false });
  const assertBlocked = () => {
    for (const name of ["Save workflow", "Check workflow", "Preview through this step", "Run workflow"]) {
      const button = screen.getByRole("button", { name }); expect(button).toBeDisabled(); fireEvent.click(button);
    }
  };
  assertBlocked();
  rerender(<ResearchWorkflowPanel {...props} configurationValid />);
  assertBlocked();
  expect(execute.mock.calls.filter(([operation]) => ["workflow_validate", "workflow_save", "workflow_preview", "workflow_run"].includes(operation))).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Use current recipe" }));
  await save();
  const saved = execute.mock.calls.find(([operation]) => operation === "workflow_save")![1].definition;
  expect(saved).toEqual(workflowFromRecipe(recipe));
});

it("opens and executes an independent saved workflow despite invalid host recipe at first entry", async () => {
  const independent: WorkflowRecord = { id: "6".repeat(32), revision: 1, data: { definition: workflowFromRecipe(recipe), definition_sha256: hash } };
  const { execute, setRecord } = setup({ configurationValid: false }, (operation, _request, normal) => operation === "workflow_list" ? { workflows: [independent] } : normal());
  setRecord(independent);
  await screen.findByRole("option", { name: independent.data.definition.name + ", v1" });
  expect(screen.getByRole("button", { name: "Save workflow" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Saved workflow"), { target: { value: independent.id } });
  expect(screen.getByRole("button", { name: "Open" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await screen.findByText("Opened revision 1.");
  expect(screen.getByRole("button", { name: "Use current recipe" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Run workflow" }));
  await waitFor(() => expect(execute).toHaveBeenCalledWith("workflow_run", expect.objectContaining({ workflow_id: independent.id, workflow_revision: 1 })));
});

it("keeps exact-result actions in the footer and switches to rerun controls without adding simultaneous actions", async () => {
  const { props, rerender, container, desktopApi } = setup(); await save();
  fireEvent.click(screen.getByRole("button", { name: "Run workflow" }));
  await screen.findByText("12 objects, review required");
  const footer = screen.getByRole("group", { name: "Workflow actions and status" });
  for (const name of ["Inspect exact result", "Mark reviewed", "Export reviewed result"]) {
    const action = within(footer).getByRole("button", { name });
    expect(container.querySelector(".workflow-body")?.contains(action)).toBe(false);
  }
  expect(within(footer).getAllByRole("button")).toHaveLength(4);
  expect(within(footer).getByRole("button", { name: "Mark reviewed" })).toBeDisabled();
  expect(within(footer).getByRole("button", { name: "Export reviewed result" })).toBeDisabled();
  fireEvent.click(within(footer).getByRole("button", { name: "Rerun / check" }));
  for (const name of ["Check workflow", "Preview through this step", "Run workflow"])
    expect(within(footer).getByRole("button", { name })).toBeEnabled();
  expect(within(footer).getAllByRole("button")).toHaveLength(4);
  fireEvent.click(within(footer).getByRole("button", { name: "Result actions" }));
  rerender(<ResearchWorkflowPanel {...props} displayedResult={result} />);
  fireEvent.click(within(footer).getByRole("button", { name: "Mark reviewed" }));
  await waitFor(() => expect(desktopApi.reviewResult).toHaveBeenCalledWith(result.id, result.revision_hash, "reviewed"));
  await waitFor(() => expect(within(footer).getByRole("button", { name: "Export reviewed result" })).toBeEnabled());
});

it("uses one enclosing scroller only while its sibling composed workflow is open", async () => {
  const { container, props, rerender } = setup();
  rerender(<div className="workflow-workspace-host">
    <ResearchWorkflowPanel {...props} />
    <details className="composed-workflows"><summary>Composed workflows</summary><div>Saved run</div></details>
  </div>);
  const style = document.createElement("style");
  style.textContent = ["ResearchWorkbench.css", "ResearchWorkflowPanel.css", "ResearchWorkflowGraphPanel.css"]
    .map((file) => readFileSync(resolve("src/renderer", file), "utf8")).join("\n");
  document.head.appendChild(style);
  try {
    const panel = screen.getByRole("region", { name: "Visual workflow builder" });
    const host = container.querySelector(".workflow-workspace-host")!;
    const body = panel.querySelector(".workflow-body")!;
    const footer = within(panel).getByRole("group", { name: "Workflow actions and status" });
    const composed = host.querySelector<HTMLDetailsElement>(":scope > .composed-workflows")!;
    // Match the actual workbench topology: classic panel and composed disclosure
    // are direct siblings. The action footer always belongs to the classic panel.
    expect(panel.parentElement).toBe(host);
    expect(panel.nextElementSibling).toBe(composed);
    expect(footer.parentElement).toBe(panel);
    expect(body.contains(footer)).toBe(false);
    expect(getComputedStyle(body).overflow).toBe("auto");
    expect(getComputedStyle(composed).maxHeight).toBe("70%");

    composed.open = true;
    expect(getComputedStyle(host).overflowY).toBe("auto");
    expect(getComputedStyle(panel).height).toBe("auto");
    expect(getComputedStyle(panel).overflow).toBe("visible");
    expect(getComputedStyle(body).overflow).toBe("visible");
    expect(getComputedStyle(composed).maxHeight).toBe("none");
    expect(getComputedStyle(composed).overflow).toBe("visible");
    expect(within(footer).getByRole("button", { name: "Run workflow" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Connected workflow nodes" })).toBeInTheDocument();

    composed.open = false;
    expect(getComputedStyle(body).overflow).toBe("auto");
    expect(getComputedStyle(composed).maxHeight).toBe("70%");
    // An unrelated nested disclosure cannot change the workspace scroll model.
    const nested = document.createElement("details");
    nested.className = "composed-workflows"; nested.open = true;
    body.appendChild(nested);
    expect(getComputedStyle(body).overflow).toBe("auto");
    await waitFor(() => expect(within(footer).getByRole("button", { name: "Save workflow" })).toBeEnabled());
  } finally {
    style.remove();
  }
});

describe("exact native agent workflow navigation", () => {
  const record: WorkflowRecord = { id: "9".repeat(32), revision: 3, data: { definition: workflowFromRecipe(recipe), definition_sha256: hash } };
  const target = { kind: "workflow" as const, id: record.id, revision: record.revision, sha256: hash };
  it("acknowledges the committed exact revision, after initial library loading", async () => {
    const complete = vi.fn();
    setup({ agentNavigation: { requestId: "exact", target, version: 1, current: () => true }, onAgentNavigationComplete: complete },
      (op, _request, normal) => op === "workflow_get" ? { workflow: record } : normal());
    await waitFor(() => expect(complete).toHaveBeenCalledWith("exact"));
    expect(screen.getByRole("region", { name: "Visual workflow builder" })).toHaveAttribute("data-agent-workflow-revision", "3");
    expect(screen.getByRole("region", { name: "Visual workflow builder" })).toHaveAttribute("data-agent-workflow-sha256", hash);
  });
  it("refuses a changed workflow without acknowledging a generic tab", async () => {
    const complete = vi.fn();
    setup({ agentNavigation: { requestId: "stale", target, version: 1, current: () => true }, onAgentNavigationComplete: complete },
      (op, _request, normal) => op === "workflow_get" ? { workflow: { ...record, revision: 4 } } : normal());
    await waitFor(() => expect(complete).toHaveBeenCalledWith("stale", expect.stringContaining("revision changed")));
    expect(screen.getByRole("region", { name: "Visual workflow builder" })).not.toHaveAttribute("data-agent-workflow-id");
  });
  it("does not adopt a delayed exact fetch after a human intent supersedes it", async () => {
    let current = true, finish!: (value: unknown) => void;
    const complete = vi.fn();
    const f = setup({ agentNavigation: { requestId: "late", target, version: 1, current: () => current }, onAgentNavigationComplete: complete },
      (op, _request, normal) => op === "workflow_get" ? new Promise(resolve => { finish = resolve; }) : normal());
    await waitFor(() => expect(f.execute).toHaveBeenCalledWith("workflow_get", { workflow_id: record.id }));
    current = false; finish({ workflow: record });
    await waitFor(() => expect(screen.getByRole("region", { name: "Visual workflow builder" })).not.toHaveAttribute("data-agent-workflow-id"));
    expect(complete).not.toHaveBeenCalled();
  });
});

it("checks every field and submits its current channel assignments in one action", async () => {
  const makeField = (id: string, name: string, names: string[]): ResearchSource => ({
    ...source, id, name, source_kind: "native", metadata: { ...source.metadata, sample_semantics: "none",
      dimensions: { ...source.metadata.dimensions!, c: 3 }, channel_names: names },
  });
  const first = makeField(source.id, "Field A", ["Structure", "Reporter", "Other"]);
  const second = makeField("4".repeat(32), "Field B", ["Other", "Structure", "Reporter"]);
  const { desktopApi } = setup({ source: first, sources: [first, second], selectedSourceIds: [first.id, second.id],
    recipe: { ...recipe, measurement_channels: [1] } }, (op, request, normal) => {
    if (op === "workflow_preflight" && request.channel_roles) return { ...request, recipe: { measurement_channels: [request.source_id === first.id ? 1 : 2] },
      workflow: { id: request.workflow_id, revision: request.workflow_revision, definition_sha256: hash } };
    return normal();
  });
  desktopApi.submitBatch = vi.fn(async () => ({ batch_id: "d".repeat(32), jobs: [] }));
  desktopApi.runBatchJob = vi.fn();
  await save();
  fireEvent.click(screen.getByLabelText("Map channels per field"));
  const submit = screen.getByRole("button", { name: "Run mapped batch" });
  const assign = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  assign("Segmentation input for Field A", "0");
  assign("Raw measurement for Field A", "1");
  assign("Segmentation input for Field B", "1");
  expect(submit).toBeDisabled();
  assign("Raw measurement for Field B", "2");
  expect(submit).toBeEnabled();
  expect(desktopApi.submitBatch).not.toHaveBeenCalled();
  assign("Segmentation input for Field B", "");
  expect(submit).toBeDisabled();
  assign("Segmentation input for Field B", "1");
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  await waitFor(() => expect(desktopApi.submitBatch).toHaveBeenCalledOnce());
  const tasks = vi.mocked(desktopApi.submitBatch).mock.calls[0][0];
  expect(tasks).toHaveLength(2);
  expect(tasks.map(task => task.request.selection)).toEqual([selection, { ...selection, c: 1 }]);
  expect(tasks[1].request.channel_roles).toMatchObject({ reference_source_id: first.id,
    measurement: { reference: { index: 1, name: "Reporter" }, assigned: { index: 2, name: "Reporter" } } });
  expect(tasks[0].request.workflow_id).toBe(tasks[1].request.workflow_id);
});

async function mappedBatchPanel() {
  const sources = ["1", "2", "3", "4", "5"].map((id, index) => ({
    ...source, id: id.repeat(32), name: `Field ${id}`, sha256: id.repeat(64), source_kind: "native" as const,
    metadata: { ...source.metadata, dimensions: { ...source.metadata.dimensions!, c: 2 }, sample_semantics: "none",
      channel_names: index % 2 ? ["Reporter", "Structure"] : ["Structure", "Reporter"] },
  }));
  const view = setup({ source: sources[0], sources, recipe: { ...recipe, measurement_channels: [1] } });
  const { props, getRecord, desktopApi, rerender } = view;
  desktopApi.submitBatch = vi.fn();
  await save();
  const batchId = "d".repeat(32), previous = "e".repeat(32);
  const channel = (index: number, name: string) => ({ index, name, acquisition_name: name });
  let ordinal = 0;
  const attempt = (index: number, state: ResearchJob["state"], phase = "initial", batch = batchId): ResearchJob => {
    const target = sources[index], id = (++ordinal).toString(16).padStart(32, "0");
    const request = {
      source_id: target.id, source_sha256: target.sha256, workflow_id: getRecord()!.id,
      workflow_revision: 1, definition_sha256: hash, selection: { ...selection, c: index % 2 },
      channel_roles: { reference_source_id: sources[0].id, reference_source_sha256: sources[0].sha256,
        segmentation: { reference: channel(0, "Structure"), assigned: channel(index % 2, "Structure") },
        measurement: { reference: channel(1, "Reporter"), assigned: channel(1 - index % 2, "Reporter") } },
    };
    return { id, operation: "workflow_run", request: { source_id: target.id, task_request: request },
      request_key: `loci-batch:${batch}:${phase}:${id}`, request_hash: target.sha256, state,
      created_at: "2026-12-13", updated_at: "2026-12-13", progress: state === "succeeded" ? 1 : 0,
      cancel_requested: state === "cancelled", result_ids: state === "succeeded" ? [result.id] : [],
      error: state === "failed" ? "Earlier attempt failed." : null };
  };
  const jobs = [
    attempt(1, "succeeded", "initial", previous),
    attempt(0, "failed"), attempt(1, "interrupted"), attempt(2, "queued"), attempt(3, "failed"), attempt(4, "running"),
    attempt(0, "succeeded", "retry"), attempt(1, "cancelled", "resume"), attempt(3, "interrupted", "retry"),
  ];
  const dispatch = (prepared: ResearchJob[]) => {
    desktopApi.runBatchJob = vi.fn(async (_id, jobId) => {
      const job = prepared.find(item => item.id === jobId)!;
      const request = job.request.task_request as Record<string, unknown>;
      return { job: { ...job, state: "succeeded", result_ids: [result.id] },
        result: { ...result, source_id: request.source_id, source_sha256: request.source_sha256, selection: request.selection },
        run: { id: job.id, data: { ...request, result_id: result.id, revision_hash: result.revision_hash } } };
    });
    return { batch_id: batchId, jobs: prepared };
  };
  const retry = attempt(1, "queued", "retry"), resume = attempt(3, "queued", "resume");
  desktopApi.retryBatch = vi.fn(async () => dispatch([...jobs, retry]));
  desktopApi.resumeBatch = vi.fn(async () => dispatch([...jobs, resume]));
  rerender(<ResearchWorkflowPanel {...props} jobs={jobs} />);
  return { ...view, batchId, previous, jobs, retry, resume };
}

it("counts exact mapped fields, keeps the current status and mapping, and isolates earlier batches", async () => {
  const { previous, desktopApi } = await mappedBatchPanel();
  const list = within(screen.getByRole("list", { name: "Batch fields" }));
  expect(screen.getByText("1 of 5 fields complete")).toBeInTheDocument();
  const rows = list.getAllByRole("listitem");
  expect(rows).toHaveLength(5);
  expect(rows[0]).toHaveTextContent("Complete (2 attempts)");
  expect(rows[1]).toHaveTextContent("Cancelled (2 attempts)");
  expect(rows[1]).toHaveTextContent("Raw measurement: Ch 2, Reporter → Ch 1, Reporter");
  expect(rows[2]).toHaveTextContent("Waiting (1 attempt)");
  expect(rows[3]).toHaveTextContent("Interrupted (2 attempts)");
  expect(rows[4]).toHaveTextContent("Running (1 attempt)");
  expect(list.queryByText("Earlier attempt failed.")).not.toBeInTheDocument();
  expect(list.getAllByRole("button", { name: "Inspect mapped result" })).toHaveLength(1);
  expect(desktopApi.execute).not.toHaveBeenCalledWith("workflow_status", expect.anything());
  fireEvent.change(screen.getByLabelText("Batch history"), { target: { value: previous } });
  expect(screen.getByText("1 of 1 field complete")).toBeInTheDocument();
  expect(list.getAllByRole("listitem")).toHaveLength(1);
  expect(list.getByText("Field 2")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retry failed batch" })).toBeDisabled();
});

it("dispatches only the chosen recovery phase even if the receipt contains the full history", async () => {
  const { desktopApi, batchId, jobs, retry, resume } = await mappedBatchPanel();
  const retryButton = screen.getByRole("button", { name: "Retry failed batch" });
  fireEvent.click(retryButton);
  await waitFor(() => expect(retryButton).toBeEnabled());
  expect(desktopApi.retryBatch).toHaveBeenCalledExactlyOnceWith(batchId);
  expect(desktopApi.runBatchJob).toHaveBeenCalledExactlyOnceWith(batchId, retry.id);
  fireEvent.click(screen.getByRole("button", { name: "Resume batch" }));
  await waitFor(() => expect(retryButton).toBeEnabled());
  expect(desktopApi.resumeBatch).toHaveBeenCalledExactlyOnceWith(batchId);
  expect(vi.mocked(desktopApi.runBatchJob!).mock.calls).toEqual([[batchId, jobs[3].id], [batchId, resume.id]]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("does not dispatch a late mapped receipt after the image scope changes", async () => {
  const { desktopApi, batchId, jobs, props, rerender } = await mappedBatchPanel();
  let finish!: () => void;
  desktopApi.runBatchJob = vi.fn();
  desktopApi.resumeBatch = vi.fn(() => new Promise<ResearchBatchReceipt>(resolve => {
    finish = () => resolve({ batch_id: batchId, jobs: [jobs[3]] });
  }));
  const resume = screen.getByRole("button", { name: "Resume batch" });
  fireEvent.click(resume);
  await waitFor(() => expect(desktopApi.resumeBatch).toHaveBeenCalledWith(batchId));
  rerender(<ResearchWorkflowPanel {...props} jobs={jobs} selection={{ ...selection, width: 30 }} />);
  finish();
  await waitFor(() => expect(resume).toBeEnabled());
  expect(desktopApi.runBatchJob).not.toHaveBeenCalled();
});

it("refreshes durable attempts when a retry acknowledgement is lost and leaves the new attempt waiting", async () => {
  const { desktopApi, jobs, props, rerender, retry } = await mappedBatchPanel();
  desktopApi.runBatchJob = vi.fn();
  desktopApi.retryBatch = vi.fn(async () => { throw new Error("Lost acknowledgement"); });
  vi.mocked(props.onRefresh).mockImplementationOnce(() => {
    rerender(<ResearchWorkflowPanel {...props} jobs={[...jobs, retry]} />);
  });
  const retryButton = screen.getByRole("button", { name: "Retry failed batch" });
  fireEvent.click(retryButton);
  await screen.findByText("Lost acknowledgement");
  expect(screen.getByText("Waiting (3 attempts)")).toBeInTheDocument();
  expect(retryButton).toBeDisabled();
  expect(desktopApi.runBatchJob).not.toHaveBeenCalled();
});

it("checks the whole recovery receipt before starting an earlier valid queued field", async () => {
  const { desktopApi, batchId, jobs, resume } = await mappedBatchPanel();
  const changed = { ...resume, request: { ...resume.request, task_request: {
    ...(resume.request.task_request as object), selection: { ...selection, width: 31 },
  } } };
  desktopApi.runBatchJob = vi.fn();
  desktopApi.resumeBatch = vi.fn(async () => ({ batch_id: batchId, jobs: [jobs[3], changed] }));
  fireEvent.click(screen.getByRole("button", { name: "Resume batch" }));
  await screen.findByText(/queued field no longer matches/);
  expect(desktopApi.runBatchJob).not.toHaveBeenCalled();
});

it("inspects a reopened mapped job on its own segmentation channel and reviews the exact revision", async () => {
  const mappedSelection = { ...selection, c: 1 };
  const field = { ...source, source_kind: "native" as const, metadata: { ...source.metadata, dimensions: { ...source.metadata.dimensions!, c: 2 },
    channel_names: ["Reporter", "Structure"], sample_semantics: "none" } };
  const channel = (index: number, name: string) => ({ index, name, acquisition_name: name });
  const roles = { reference_source_id: "8".repeat(32), reference_source_sha256: "f".repeat(64),
    segmentation: { reference: channel(0, "Structure"), assigned: channel(1, "Structure") },
    measurement: { reference: channel(1, "Reporter"), assigned: channel(0, "Reporter") } };
  const { props, desktopApi, rerender, getRecord, receipt } = setup({ source: field, sources: [field], displayedResult: result },
    (op, _request, normal) => {
      if (op !== "workflow_status") return normal();
      const status = normal() as { state: string; workflow_outdated: boolean };
      return { ...status, run: { id: runId, data: { ...receipt().data, selection: mappedSelection, channel_roles: roles } } };
    });
  desktopApi.submitBatch = vi.fn();
  await save();
  const saved = getRecord()!;
  const request = { source_id: field.id, source_sha256: field.sha256, selection: mappedSelection,
    workflow_id: saved.id, workflow_revision: saved.revision, definition_sha256: hash, channel_roles: roles };
  const job: ResearchJob = { id: runId, operation: "workflow_run", request: { task_request: request, source_id: field.id },
    request_key: "loci-batch:" + "b".repeat(32) + ":initial:00000", state: "succeeded", request_hash: hash,
    created_at: "", updated_at: "", progress: 1, cancel_requested: false, result_ids: [result.id], error: null };
  rerender(<ResearchWorkflowPanel {...props} jobs={[job]} />);
  fireEvent.click(screen.getByRole("button", { name: "Inspect mapped result" }));
  await waitFor(() => expect(props.onReview).toHaveBeenCalledWith(result, runId));
  fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
  await waitFor(() => expect(desktopApi.reviewResult).toHaveBeenCalledWith(result.id, result.revision_hash, "reviewed"));
});
