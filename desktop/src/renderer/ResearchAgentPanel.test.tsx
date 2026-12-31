// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ResearchAgentAccessReceipt,
  ResearchAgentAccessRequest,
  ResearchDesktopApi,
  ResearchRecipe,
  ResearchSelection,
  ResearchSnapshot,
  ResearchSource,
} from "../shared/research-contracts";
import { ResearchAgentPanel } from "./ResearchAgentPanel";
import { AgentConnectionReceipt } from "./AgentConnectionReceipt";
import { CELLPOSE_SAM_SHA256, CELLPOSE_SAM_V2_SHA256 } from "../shared/model-registry";
import { PUMA_CONVERSION_RECEIPT_SHA256, PUMA_CONVERTED_WEIGHTS_SHA256 } from "../shared/model-library";
import { specialist } from "../shared/specialists";
import sessionFixture from "./__fixtures__/agent-sessions-snapshot.json";

afterEach(cleanup);

const source: ResearchSource = {
  id: "a".repeat(32),
  name: "Untrusted source name",
  sha256: "b".repeat(64),
  metadata: { dimensions: { t: 1, c: 2, z: 4, y: 32, x: 32 } },
};
const selection: ResearchSelection = {
  x: 2, y: 3, width: 20, height: 18, t: 0, c: 1, z: 1, z_stop: 3, level: 0,
};
const recipe: ResearchRecipe = {
  steps: [{ op: "subtract_background", sigma: 2, clip_negative: true }],
  segmentation: { method: "components", threshold: 12, polarity: "bright", min_size: 4, exclude_border: false },
  measurement_channels: [0, 1],
  gates: [],
  working_bytes: 512 * 1024 ** 2,
};
const validation = {
  source_id: source.id,
  selection: { c: 1, height: 18, level: 0, t: 0, width: 20, x: 2, y: 3, z: 1, z_stop: 3 },
  recipe_sha256: "c".repeat(64),
  estimated_working_bytes: 123456,
  resolved_device: "cpu",
  scientific_validation: "unvalidated-research-method",
};
const receipt: ResearchAgentAccessReceipt = {
  schema: "loci.agent-policy/v1",
  policy_sha256: "d".repeat(64),
  project_id: "e".repeat(32),
  recipe_sha256: validation.recipe_sha256,
  policy_filename: "agent-policy.json",
  config_filename: "mcp-config.json",
  disclosures: ["measurements", "previews"],
  operations: [
    "cancel_job", "inspect_source", "job_status", "preview_recipe", "result", "result_view",
    "submit_recipe", "validate_recipe",
  ],
  source_id: source.id,
  selection: validation.selection,
};

function bridge(
  execute: ResearchDesktopApi["execute"],
  createAgentAccess: NonNullable<ResearchDesktopApi["createAgentAccess"]> = vi.fn(),
): ResearchDesktopApi {
  return {
    createStudy: vi.fn(), openStudy: vi.fn(), getSnapshot: vi.fn(), addSources: vi.fn(),
    execute, createAgentAccess, reviewResult: vi.fn(), exportResult: vi.fn(), cancelJob: vi.fn(),
  };
}

function renderPanel(
  api: ResearchDesktopApi,
  currentSource = source,
  currentSelection = selection,
  currentRecipe = recipe,
) {
  const props = {
    api, source: currentSource, selection: currentSelection, recipe: currentRecipe,
    report: async <T,>(work: () => Promise<T>) => work(),
    busy: false, onBusyChange: vi.fn(),
  };
  const rendered = render(<ResearchAgentPanel {...props} />);
  fireEvent.click(screen.getByText("Customize permissions"));
  return { ...rendered, props };
}

describe("ResearchAgentPanel", () => {
  it("only shares a selected, installed model and clears it on source changes", async () => {
    const id = "gelgenie-universal-v1", { sha256, size_bytes } = specialist(id);
    const model = { id, sha256 } as const;
    const create = vi.fn().mockResolvedValue(null), status = vi.fn().mockResolvedValue({
      model_id: id, sha256, size_bytes, ready: true, model_ready: true, platform_supported: true, runtime_ready: true,
    });
    const operations: ResearchSnapshot["operations"] = {
      classical_run: { summary: "Classical", mutates: true, agent_execution: "task" },
      specialist_predict: { summary: "Image models", mutates: true, agent_execution: "task", agent_models: [model] },
      trackastra_compare: { summary: "Compare links", mutates: false, agent_execution: "read",
        agent_models: [{ id: "trackastra-general-2d", sha256: "4".repeat(64) }] },
    };
    const plane = { x: 0, y: 0, t: 0, c: 0, z: 0, width: 64, height: 64, level: 0 };
    const dimensions = { t: 1, c: 1, z: 1, y: 64, x: 64, s: 1 };
    const image: ResearchSource = { ...source, source_kind: "native",
      metadata: { dimensions, levels: [{ index: 0, dimensions }], selected_series: 0, sample_semantics: "none",
        axes: "YX", channel_dtypes: ["<u2"] } };
    const setup = vi.fn();
    const { props, rerender } = renderPanel({
      ...bridge(vi.fn().mockResolvedValue({ ...validation, selection: plane }), create),
      specialistStatus: status, setupSpecialist: setup, cancelSpecialistDownload: vi.fn(),
    }, image, plane, { ...recipe, measurement_channels: [0] });
    rerender(<ResearchAgentPanel {...props} operations={operations} />);
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "analyze" } });
    const button = screen.getByRole("button", { name: /Grant selected access/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].actions).toEqual(["classical_run"]);
    expect(create.mock.calls[0][0]).not.toHaveProperty("zoo_models");
    expect(status).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Share an image model"));
    fireEvent.change(screen.getByRole("combobox", { name: "Model Zoo" }), { target: { value: id } });
    fireEvent.click(await screen.findByText("Add to grant"));
    expect(status).toHaveBeenCalledExactlyOnceWith(id);
    expect(setup).not.toHaveBeenCalled();
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1][0]).toMatchObject({ actions: ["classical_run", "specialist_predict"], zoo_models: [model] });
    expect(screen.getByText("Image models (1)")).toBeVisible();
    rerender(<ResearchAgentPanel {...props} source={{ ...image, sha256: "e".repeat(64) }} operations={operations} />);
    expect(screen.queryByText("Image models (1)")).not.toBeInTheDocument();
  });
  it("keeps Cellpose separate from Analyze and issues the exact measurement list on the selected plane", async () => {
    const getCellposeStatus = vi.fn().mockResolvedValue({
      profileId: "cellpose-sam-v2", ready: true, package: { exact: true, installedVersion: "4.2.1.1" },
      model: { artifactId: "cpsam_v2", present: true, verified: true, expectedSha256: CELLPOSE_SAM_V2_SHA256 },
    });
    vi.stubGlobal("loci", { getCellposeStatus });
    try {
      const plane = { ...selection };
      delete plane.z_stop;
      const create = vi.fn().mockResolvedValue(null);
      const operations: ResearchSnapshot["operations"] = {
        classical_run: { summary: "Classical", mutates: true, agent_execution: "task" },
        cellpose_model_status: { summary: "Installed Cellpose", mutates: false, agent_execution: "read" },
        cellpose_preview: { summary: "Cellpose preview", mutates: false, agent_execution: "task" },
        cellpose_adopt: { summary: "Adopt inspected preview", mutates: true, agent_execution: "task" },
      };
      const { props, rerender } = renderPanel(bridge(vi.fn().mockResolvedValue({ ...validation, selection: plane }), create),
        source, plane, { ...recipe, measurement_channels: [0] });
      rerender(<ResearchAgentPanel {...props} operations={operations} />);
      expect(getCellposeStatus).not.toHaveBeenCalled();
      const access = screen.getByLabelText("Assistant access level");
      fireEvent.change(access, { target: { value: "analyze" } });
      const optIn = await screen.findByLabelText("Use installed Cellpose-SAM v2");
      const grant = screen.getByRole("button", { name: /Grant selected access/ });
      expect(optIn).not.toBeChecked();
      await waitFor(() => expect(grant).toBeEnabled());
      fireEvent.click(grant);
      await waitFor(() => expect(create).toHaveBeenCalledOnce());
      expect(create.mock.calls[0][0].actions).toEqual(["classical_run"]);
      expect(create.mock.calls[0][0]).not.toHaveProperty("cellpose_measurement_channels");
      fireEvent.change(access, { target: { value: "custom" } });
      fireEvent.click(optIn);
      fireEvent.click(screen.getByText("Checkpoint and runtime"));
      expect(screen.getByText("cpsam_v2, Cellpose 4.2.1.1, CPU")).toBeVisible();
      expect(screen.getByText(CELLPOSE_SAM_V2_SHA256)).toBeVisible();
      fireEvent.click(screen.getByText("Measure raw channels (0)"));
      expect(screen.getByLabelText("Grant Cellpose measurement channel 1")).not.toBeChecked();
      fireEvent.click(screen.getByLabelText("Grant Cellpose measurement channel 2"));
      expect(create).toHaveBeenCalledOnce();
      await waitFor(() => expect(grant).toBeEnabled());
      fireEvent.click(grant);
      await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
      expect(create.mock.calls[1][0]).toMatchObject({
        allow_cellpose_model: true, cellpose_profile_id: "cellpose-sam-v2", cellpose_measurement_channels: [1], actions: Object.keys(operations).sort(), selection: plane,
      });
      expect(create.mock.calls[1][0]).not.toHaveProperty("allow_nuclei_model");
      fireEvent.click(optIn);
      fireEvent.click(optIn);
      expect(screen.getByText("Measure raw channels (0)")).toBeVisible();
      fireEvent.click(screen.getByLabelText("Grant Cellpose measurement channel 1"));
      getCellposeStatus.mockResolvedValueOnce({ profileId: "cellpose-sam", ready: true,
        package: { exact: true, installedVersion: "4.2.1.1" },
        model: { artifactId: "cpsam", present: true, verified: true, expectedSha256: CELLPOSE_SAM_SHA256 } });
      const checkpoint = screen.getByRole("combobox", { name: "Cellpose checkpoint" });
      fireEvent.change(checkpoint, { target: { value: "cellpose-sam" } });
      const original = await screen.findByLabelText("Use installed Cellpose-SAM original");
      expect(original).not.toBeChecked();
      expect(getCellposeStatus).toHaveBeenLastCalledWith("cellpose-sam");
      fireEvent.click(original);
      expect(screen.getByText("Measure raw channels (0)")).toBeVisible();
      fireEvent.click(screen.getByText("Checkpoint and runtime"));
      expect(screen.getByText(CELLPOSE_SAM_SHA256)).toBeVisible();
      fireEvent.click(grant);
      await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
      expect(create.mock.calls[2][0]).toMatchObject({
        allow_cellpose_model: true, cellpose_profile_id: "cellpose-sam", cellpose_measurement_channels: [],
      });
      expect(create.mock.calls[2][0]).not.toHaveProperty("allow_cellpose_setup_request");
      fireEvent.change(checkpoint, { target: { value: "cellpose-sam-v2" } });
      expect(await screen.findByLabelText("Use installed Cellpose-SAM v2")).not.toBeChecked();
      fireEvent.change(access, { target: { value: "full" } });
      expect(screen.getByLabelText("Use installed Cellpose-SAM v2")).not.toBeChecked();
      getCellposeStatus.mockResolvedValue({ profileId: "cellpose-sam", ready: true, package: { exact: true },
        model: { artifactId: "cpsam", present: true, verified: true, expectedSha256: "0".repeat(64) } });
      rerender(<ResearchAgentPanel {...props} operations={operations} modelLibraryOpen />);
      const choose = vi.fn();
      rerender(<ResearchAgentPanel {...props} operations={operations} onChooseCellposeModel={choose} />);
      fireEvent.click(await screen.findByText("Set up Cellpose in Model Zoo"));
      expect(choose).toHaveBeenCalledOnce();
      expect(screen.queryByLabelText("Use installed Cellpose-SAM v2")).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("accepts the exact setup receipt and clears the setup opt-in after Model Zoo opens", async () => {
    const status = {
      profileId: "cellpose-sam-v2", ready: false, package: { exact: true, installedVersion: "4.2.1.1" },
      model: { artifactId: "cpsam_v2", present: false, verified: false, expectedSha256: CELLPOSE_SAM_V2_SHA256 },
    };
    const getCellposeStatus = vi.fn().mockResolvedValue(status);
    vi.stubGlobal("loci", { getCellposeStatus });
    try {
      const plane = { ...selection };
      delete plane.z_stop;
      const analyzeReceipt: ResearchAgentAccessReceipt = {
        ...receipt, schema: "loci.agent-policy/v5", permission_mode: "ask_approval",
        selection: plane, plugin_filename: "plugin/plugin.json",
        disclosures: ["geometry", "source_names", "previews", "measurements", "provenance", "agent_metadata"],
        operations: [
          "agent_task_read", "agent_task_write", "analysis_context", "cancel_job", "inspect_source",
          "job_status", "preview_recipe", "result", "result_view", "review_history", "set_source_display",
          "source_display", "source_image", "study_results", "submit_action", "submit_recipe",
          "validate_action", "validate_recipe",
        ],
        actions: ["classical_run"], sources: [{ id: source.id, sha256: source.sha256 }], export_scope: "listed",
        delegation: { id: "f".repeat(32), client_id: "codex", expires_at: null, result_scope: "granted-sources" },
      };
      const create = vi.fn()
        .mockResolvedValueOnce({ ...analyzeReceipt, operations: [...analyzeReceipt.operations, "request_model_setup"] })
        .mockResolvedValueOnce({ ...analyzeReceipt, policy_sha256: "1".repeat(64) });
      const operations: ResearchSnapshot["operations"] = {
        classical_run: { summary: "Classical", mutates: true, agent_execution: "task" },
        cellpose_model_status: { summary: "Installed Cellpose", mutates: false, agent_execution: "read" },
        cellpose_preview: { summary: "Cellpose preview", mutates: false, agent_execution: "task" },
        cellpose_adopt: { summary: "Adopt inspected preview", mutates: true, agent_execution: "task" },
      };
      const { props, rerender } = renderPanel(bridge(vi.fn().mockResolvedValue({ ...validation, selection: plane }), create),
        source, plane, { ...recipe, measurement_channels: [0] });
      rerender(<ResearchAgentPanel {...props} operations={operations} />);
      fireEvent.change(screen.getByLabelText("Assistant client"), { target: { value: "codex" } });
      fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "analyze" } });
      fireEvent.change(screen.getByLabelText("Session permission mode"), { target: { value: "ask_approval" } });
      const optIn = await screen.findByLabelText("Let this assistant request Cellpose-SAM v2 setup");
      expect(optIn).not.toBeChecked();
      expect(screen.queryByLabelText("Use installed Cellpose-SAM v2")).toBeNull();
      fireEvent.click(optIn);
      const submit = () => fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
      await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
      submit();
      const firstReceipt = await screen.findByLabelText("Created agent access receipt");
      expect(within(firstReceipt).getByRole("status")).toHaveTextContent("Waiting for your assistant");
      const request = create.mock.calls[0][0];
      expect(request).toMatchObject({ allow_cellpose_setup_request: true, actions: ["classical_run"] });
      expect(request).not.toHaveProperty("allow_cellpose_model");
      expect(request).not.toHaveProperty("cellpose_measurement_channels");

      rerender(<ResearchAgentPanel {...props} operations={operations} modelLibraryOpen />);
      getCellposeStatus.mockResolvedValue({ ...status, ready: true, model: { ...status.model, present: true, verified: true } });
      rerender(<ResearchAgentPanel {...props} operations={operations} />);
      expect(await screen.findByLabelText("Use installed Cellpose-SAM v2")).not.toBeChecked();
      expect(screen.queryByLabelText("Let this assistant request Cellpose-SAM v2 setup")).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
      submit();
      const secondReceipt = await screen.findByLabelText("Created agent access receipt");
      expect(within(secondReceipt).getByRole("status")).toHaveTextContent("Waiting for your assistant");
      expect(create).toHaveBeenCalledTimes(2);
      expect(create.mock.calls[1][0]).not.toHaveProperty("allow_cellpose_setup_request");
      expect(create.mock.calls[1][0]).not.toHaveProperty("allow_cellpose_model");
    } finally { vi.unstubAllGlobals(); }
  });

  it("adds the installed nuclei model only after a separate grant on a native plane", async () => {
    const plane = { ...selection };
    delete plane.z_stop;
    const create = vi.fn().mockResolvedValue(null);
    const execute = vi.fn(async (_op: string, request: Record<string, unknown>) => ({
      ...validation, selection: request.selection,
    }));
    const { props, rerender } = renderPanel(bridge(execute, create), source, plane);
    const operations: ResearchSnapshot["operations"] = {
      classical_run: { summary: "Classical segmentation", mutates: true, agent_execution: "task" },
      model_list: { summary: "Installed models", mutates: false, agent_execution: "read" },
      model_preview: { summary: "Preview", mutates: false, agent_execution: "task" },
      model_run: { summary: "Adopt", mutates: true, agent_execution: "task" },
    };
    rerender(<ResearchAgentPanel {...props} operations={operations} nucleiModelReady />);
    const access = screen.getByLabelText("Assistant access level");
    fireEvent.change(access, { target: { value: "analyze" } });
    const optIn = screen.getByLabelText("Use installed nuclei ONNX model");
    const grant = screen.getByRole("button", { name: /Grant selected access/ });
    expect(optIn).not.toBeChecked();
    await waitFor(() => expect(grant).toBeEnabled());
    fireEvent.click(grant);
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].actions).toEqual(["classical_run"]);
    expect(create.mock.calls[0][0]).not.toHaveProperty("allow_nuclei_model");

    fireEvent.click(optIn);
    fireEvent.click(grant);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1][0]).toMatchObject({
      allow_nuclei_model: true, actions: Object.keys(operations).sort(),
    });
    fireEvent.change(access, { target: { value: "full" } });
    expect(screen.getByLabelText("Use installed nuclei ONNX model")).not.toBeChecked();
    rerender(<ResearchAgentPanel {...props} operations={operations} nucleiModelReady selection={selection} />);
    fireEvent.click(screen.getByLabelText("Use installed nuclei ONNX model"));
    expect(screen.getByText("Select one native Z plane of a scalar image.")).toBeVisible();
    expect(grant).toBeDisabled();
    await waitFor(() => expect(execute).toHaveBeenLastCalledWith("validate_recipe", expect.objectContaining({ selection })));
  });

  it("requires explicit task sharing and all disclosures without granting execution", async () => {
    const createAgentAccess = vi.fn().mockResolvedValue(null);
    const { props, rerender } = renderPanel(bridge(vi.fn().mockResolvedValue(validation), createAgentAccess));
    const share = screen.getByLabelText("Share plans and assessments");
    expect(share).not.toBeChecked();
    fireEvent.click(share);
    expect(screen.getByText(/Plans and assessments require source-scoped results/)).toBeVisible();
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "inspect" } });
    fireEvent.click(screen.getByText("Customize permissions"));
    expect(screen.getByLabelText("Share plans and assessments")).not.toBeChecked();
    fireEvent.click(screen.getByLabelText("Share plans and assessments"));
    expect(screen.getByLabelText("Allow durable recipe runs and result reads")).not.toBeChecked();
    expect(screen.getByText(/Resulting tool scope:/).closest("p")).toHaveTextContent("agent_task_read, agent_task_write");
    fireEvent.click(screen.getByLabelText("Disclose measurements"));
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Disclose measurements"));
    await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      allow_task_records: true, allow_run: false, allow_export: false,
      delegation: expect.objectContaining({ result_scope: "granted-sources", allow_review: false }),
    })));
    rerender(<ResearchAgentPanel {...props} source={{ ...source, id: "f".repeat(32) }} />);
    expect(screen.getByLabelText("Share plans and assessments")).not.toBeChecked();
  });
  it("requires explicit graph access and retains existing native action grants", async () => {
    // Native destination cancellation still exposes the exact requested scope.
    const createAgentAccess = vi.fn().mockResolvedValue(null);
    const api = bridge(vi.fn().mockResolvedValue(validation), createAgentAccess);
    const { props, rerender } = renderPanel(api);
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "inspect" } });
    fireEvent.click(screen.getByLabelText("Allow durable recipe runs and result reads"));
    const graph = screen.getByLabelText("Compose reusable workflows from granted actions");
    expect(graph).not.toBeChecked();
    fireEvent.click(graph);
    await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      allow_workflow_graph: true, allow_run: true, actions: [],
      delegation: expect.objectContaining({ result_scope: "granted-sources" }),
    })));
    rerender(<ResearchAgentPanel {...props} source={{ ...source, id: "e".repeat(32) }} />);
    expect(screen.getByLabelText("Compose reusable workflows from granted actions")).not.toBeChecked();
  });
  it("refuses scope checks and access creation while numeric configuration is unfinished", async () => {
    const execute = vi.fn().mockResolvedValue(validation);
    const createAgentAccess = vi.fn();
    const props = { api: bridge(execute, createAgentAccess), source, selection, recipe,
      report: async <T,>(work: () => Promise<T>) => work(), busy: false, onBusyChange: vi.fn() };
    const { rerender } = render(<ResearchAgentPanel {...props} configurationValid={false} />);
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "inspect" } });
    fireEvent.click(screen.getByText("Customize permissions"));
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    expect(execute).not.toHaveBeenCalled();
    expect(createAgentAccess).not.toHaveBeenCalled();
    rerender(<ResearchAgentPanel {...props} configurationValid />);
    await waitFor(() => expect(execute).toHaveBeenCalledExactlyOnceWith("validate_recipe", expect.objectContaining({ recipe })));
    expect(screen.getByLabelText("Assistant access level")).toHaveValue("inspect");
    await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
    rerender(<ResearchAgentPanel {...props} configurationValid={false} />);
    expect(screen.queryByLabelText("Exact recipe validation")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("grants the full explicit study snapshot and invalidates the receipt when it changes", async () => {
    const second = { ...source, id: "2".repeat(32), sha256: "3".repeat(64), name: "Second source" };
    const operations: ResearchSnapshot["operations"] = {
      classical_run: { summary: "Run classical segmentation", mutates: true, agent_execution: "task" },
      correction_info: { summary: "Inspect labels for correction", mutates: false, agent_execution: "read" },
      correct_result: { summary: "Correct labels", mutates: true, agent_execution: "task" },
    };
    const createAgentAccess = vi.fn(async (request) => ({
      ...receipt, schema: "loci.agent-policy/v4", plugin_filename: "plugin/plugin.json",
      delegation: { id: "f".repeat(32), client_id: request.delegation.client_id,
        expires_at: request.delegation.expires_at, result_scope: request.delegation.result_scope },
      actions: request.actions, sources: request.source_scope.sources, export_scope: "directory",
      disclosures: request.disclosures,
      operations: ["inspect_source", "validate_recipe", "analysis_context", "preview_recipe", "submit_recipe",
        "job_status", "cancel_job", "result", "result_view", "export_result", "source_image", "source_display",
        "set_source_display", "review_history", "study_results", "review_result", "validate_action", "inspect_action", "submit_action",
        "agent_task_read", "agent_task_write"],
    })) as NonNullable<ResearchDesktopApi["createAgentAccess"]>;
    const api = bridge(vi.fn().mockResolvedValue(validation), createAgentAccess);
    const props = { api, source, selection, recipe, operations, studySources: [source, second],
      report: async <T,>(work: () => Promise<T>) => work(), busy: false, onBusyChange: vi.fn() };
    const { rerender } = render(<ResearchAgentPanel {...props} />);
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "full" } });
    await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
    expect(createAgentAccess).not.toHaveBeenCalled();
    expect(screen.getByText(/all 2 current sources/)).toBeVisible();
    fireEvent.click(screen.getByText("Customize permissions"));
    fireEvent.click(screen.getByText("Included actions (3)"));
    expect(screen.getByText("Run classical segmentation")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await screen.findByLabelText("Created agent access receipt");
    expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      allow_run: true, allow_export: true, export_names: [], export_scope: "directory",
      actions: ["classical_run", "correct_result", "correction_info"],
      delegation: { client_id: "codex", expires_at: null, result_scope: "granted-sources", allow_review: true },
      source_scope: { mode: "study-sources", sources: [source, second].map(({ id, sha256 }) => ({ id, sha256 })) },
    }));
    rerender(<ResearchAgentPanel {...props} configurationValid={false} />);
    expect(screen.getByLabelText("Created agent access receipt")).toBeVisible();
    expect(screen.getByLabelText("Assistant access level")).toHaveValue("full");
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    rerender(<ResearchAgentPanel {...props} studySources={[source, second, { ...second, id: "4".repeat(32) }]} />);
    await waitFor(() => expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument());
    expect(createAgentAccess).toHaveBeenCalledTimes(1);
  });

  it("keeps task actions out of Inspect and invalidates a receipt when the action catalogue changes", async () => {
    const operations: ResearchSnapshot["operations"] = {
      classical_run: { summary: "Run classical segmentation", mutates: true, agent_execution: "task" },
      correction_info: { summary: "Inspect labels", mutates: false, agent_execution: "read" },
    };
    const createAgentAccess = vi.fn(async (request) => ({
      ...receipt, schema: "loci.agent-policy/v4", plugin_filename: "plugin/plugin.json",
      delegation: { id: "f".repeat(32), client_id: request.delegation.client_id,
        expires_at: request.delegation.expires_at, result_scope: request.delegation.result_scope },
      actions: request.actions, sources: [{ id: source.id, sha256: source.sha256 }], export_scope: "listed",
      disclosures: request.disclosures,
      operations: ["inspect_source", "validate_recipe", "analysis_context", "result", "result_view",
        "source_image", "review_history", "study_results", "validate_action", "inspect_action"],
    })) as NonNullable<ResearchDesktopApi["createAgentAccess"]>;
    const props = { api: bridge(vi.fn().mockResolvedValue(validation), createAgentAccess), source, selection, recipe,
      operations, report: async <T,>(work: () => Promise<T>) => work(), busy: false, onBusyChange: vi.fn() };
    const { rerender } = render(<ResearchAgentPanel {...props} />);
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "inspect" } });
    await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await screen.findByLabelText("Created agent access receipt");
    expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      actions: ["correction_info"], allow_run: false, allow_export: false,
      delegation: expect.objectContaining({ allow_review: false }),
    }));
    rerender(<ResearchAgentPanel {...props} operations={{ classical_run: operations.classical_run }} />);
    await waitFor(() => expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    expect(createAgentAccess).toHaveBeenCalledTimes(1);
  });

  it("rejects a full-study receipt that omits a granted source", async () => {
    const second = { ...source, id: "2".repeat(32), sha256: "3".repeat(64) };
    const errors: string[] = [];
    const createAgentAccess = vi.fn(async (request) => ({
      ...receipt, schema: "loci.agent-policy/v4", plugin_filename: "plugin/plugin.json",
      delegation: { id: "f".repeat(32), client_id: "codex", expires_at: null, result_scope: "granted-sources" },
      actions: request.actions, sources: [{ id: source.id, sha256: source.sha256 }], export_scope: "directory",
      disclosures: request.disclosures,
      operations: ["inspect_source", "validate_recipe", "analysis_context", "preview_recipe", "submit_recipe",
        "job_status", "cancel_job", "result", "result_view", "export_result", "source_image", "source_display",
        "set_source_display", "review_history", "study_results", "review_result", "validate_action", "inspect_action"],
    })) as NonNullable<ResearchDesktopApi["createAgentAccess"]>;
    render(<ResearchAgentPanel api={bridge(vi.fn().mockResolvedValue(validation), createAgentAccess)}
      source={source} selection={selection} recipe={recipe} studySources={[source, second]}
      operations={{ correction_info: { summary: "Inspect labels", mutates: false, agent_execution: "read" } }}
      report={async <T,>(work: () => Promise<T>) => { try { return await work(); } catch (error) { errors.push(String(error)); return undefined; } }}
      busy={false} onBusyChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "full" } });
    await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(errors).toEqual([expect.stringContaining("receipt did not match")]));
    expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument();
  });

  it("grants named agent approval independently of execution and verifies its receipt", async () => {
    const createAgentAccess = vi.fn(async (request) => ({
      ...receipt, schema: "loci.agent-policy/v4", plugin_filename: "plugin/plugin.json",
      delegation: { id: "f".repeat(32), client_id: request.delegation.client_id,
        expires_at: request.delegation.expires_at, result_scope: request.delegation.result_scope },
      actions: [], sources: [{ id: source.id, sha256: source.sha256 }], export_scope: "listed",
      disclosures: ["agent_metadata"],
      operations: ["inspect_source", "validate_recipe", "analysis_context", "result", "review_history", "review_result", "study_results"],
    })) as NonNullable<ResearchDesktopApi["createAgentAccess"]>;
    renderPanel(bridge(vi.fn().mockResolvedValue(validation), createAgentAccess));
    fireEvent.click(screen.getByLabelText("Allow the assistant to approve or exclude result revisions"));
    await screen.findByLabelText("Exact recipe validation");
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Disclose agent_metadata"));
    fireEvent.change(screen.getByLabelText("Agent access expiry"), { target: { value: "24" } });
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await screen.findByLabelText("Created agent access receipt");
    expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      allow_run: false,
      delegation: { client_id: "codex", expires_at: expect.any(String), result_scope: "pinned-recipes", allow_review: true },
    }));
    fireEvent.change(screen.getByLabelText("Assistant client"), { target: { value: "claude" } });
    expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument();
  });

  it("starts every disclosure and operation grant denied", () => {
    renderPanel(bridge(vi.fn()));
    for (const disclosure of ["geometry", "source_names", "previews", "measurements", "provenance", "agent_metadata"])
      expect(screen.getByLabelText(`Disclose ${disclosure}`)).not.toBeChecked();
    expect(screen.getByLabelText("Allow display-only recipe previews")).not.toBeChecked();
    expect(screen.getByLabelText("Allow durable recipe runs and result reads")).not.toBeChecked();
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
  });

  it("shows context access only with the explicit metadata disclosure", async () => {
    const execute = vi.fn().mockResolvedValue(validation);
    const contextReceipt = {
      ...receipt, disclosures: ["agent_metadata"],
      operations: ["analysis_context", "inspect_source", "validate_recipe"],
    };
    const createAgentAccess = vi.fn().mockResolvedValue(contextReceipt);
    renderPanel(bridge(execute, createAgentAccess));
    expect(screen.queryByText(/static\).*analysis_context/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Disclose agent_metadata"));
    expect(screen.getByText(/provider may receive Analysis context/)).toBeVisible();
    expect(screen.getByText(/static\).*analysis_context/)).not.toBeVisible();
    fireEvent.click(screen.getByText("Technical record"));
    expect(screen.getByText(/static\).*analysis_context/)).toBeVisible();
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    expect(await screen.findByLabelText("Created agent access receipt"))
      .toHaveTextContent("analysis_context");
    expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      disclosures: ["agent_metadata"], allow_preview: false, allow_run: false,
    }));
    fireEvent.click(screen.getByLabelText("Disclose agent_metadata"));
    expect(screen.queryByText(/static\).*analysis_context/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument();
  });

  it("shows the scope, covered channels and effects before granting access", async () => {
    const create = vi.fn();
    const { props, rerender } = renderPanel(bridge(vi.fn().mockResolvedValue(validation), create));
    await screen.findByLabelText("Exact recipe validation");
    expect(screen.getAllByText("Technical record")).toHaveLength(1);
    expect(screen.getByText(/Source and recipe checks only/)).toBeVisible();
    expect(screen.queryByText(/without confirmation/)).toBeNull();
    rerender(<ResearchAgentPanel {...props} operations={{
      classical_run: { summary: "Classical", mutates: true, agent_execution: "task" },
    }} />);
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "analyze" } });
    expect(screen.getByLabelText("Agent access expiry")).toBeVisible();
    expect(screen.getByText("Display channels")).toBeVisible();
    expect(screen.getByText(/without confirmation/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Session permission mode"), { target: { value: "ask_approval" } });
    expect(screen.queryByText(/without confirmation/)).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("creates access from the unchanged validated scope with exact grants and limits", async () => {
    const execute = vi.fn().mockResolvedValue(validation);
    const createAgentAccess = vi.fn().mockResolvedValue(receipt);
    renderPanel(bridge(execute, createAgentAccess));
    const validationCard = await screen.findByLabelText("Exact recipe validation");
    expect(validationCard).toHaveTextContent("Scope and settings checked");
    expect(within(validationCard).getByText(validation.recipe_sha256)).not.toBeVisible();
    expect(within(validationCard).getByText(/unvalidated-research-method/)).not.toBeVisible();
    fireEvent.click(screen.getByLabelText("Allow display-only recipe previews"));
    fireEvent.click(screen.getByLabelText("Allow durable recipe runs and result reads"));
    fireEvent.click(screen.getByLabelText("Disclose previews"));
    fireEvent.click(screen.getByLabelText("Disclose measurements"));
    fireEvent.change(screen.getByLabelText("Agent CPU seconds"), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText("Agent memory MiB"), { target: { value: "512" } });
    fireEvent.change(screen.getByLabelText("Agent concurrency"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(createAgentAccess).toHaveBeenCalledWith({
      client: "codex",
      source_id: source.id,
      selection,
      recipe,
      allow_preview: true,
      allow_run: true,
      allow_export: false,
      export_names: [],
      disclosures: ["previews", "measurements"],
      limits: { cpu_seconds: 60, memory_bytes: 512 * 1024 ** 2, concurrency: 2 },
    }));
    expect(await screen.findByLabelText("Created agent access receipt")).toHaveTextContent("agent-policy.json");
    const ready = screen.getByLabelText("Created agent access receipt");
    expect(ready).not.toHaveTextContent("/Users/");
    const policyHash = within(ready).getByText(receipt.policy_sha256);
    expect(policyHash).not.toBeVisible();
    fireEvent.click(within(ready).getByText("Connection record"));
    expect(policyHash).toBeVisible();
  });

  it("rejects invalid limits and unsupported reference-bound recipes", async () => {
    const execute = vi.fn().mockResolvedValue(validation);
    const { rerender, props } = renderPanel(bridge(execute));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.change(screen.getByLabelText("Agent memory MiB"), { target: { value: "63" } });
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    expect(screen.getByText(/Use integer limits/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Agent memory MiB"), { target: { value: "128" } });
    expect(screen.getByText(/at least 512 MiB per task/)).toBeVisible();

    const referenceRecipe: ResearchRecipe = {
      ...recipe,
      references: { flatfield: { source_id: source.id, selection } },
    };
    rerender(<ResearchAgentPanel {...props} recipe={referenceRecipe} />);
    expect(screen.getByText(/currently reject flat-field and dark-field references/)).toBeVisible();
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    expect(execute).toHaveBeenCalledOnce();
  });

  it("requires every export disclosure and an exact safe directory name", async () => {
    const execute = vi.fn().mockResolvedValue(validation);
    const exportReceipt: ResearchAgentAccessReceipt = {
      ...receipt,
      disclosures: ["geometry", "measurements", "previews", "provenance", "source_names"],
      operations: [
        "cancel_job", "export_result", "inspect_source", "job_status", "result", "result_view",
        "submit_recipe", "validate_recipe",
      ],
    };
    const createAgentAccess = vi.fn().mockResolvedValue(exportReceipt);
    renderPanel(bridge(execute, createAgentAccess));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow durable recipe runs and result reads"));
    fireEvent.click(screen.getByLabelText("Allow exact reviewed-result export"));
    fireEvent.change(screen.getByLabelText("Exact export names"), {
      target: { value: "experiment-01-reviewed" },
    });
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    for (const category of ["geometry", "source_names", "previews", "measurements", "provenance"])
      fireEvent.click(screen.getByLabelText(`Disclose ${category}`));
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      allow_run: true,
      allow_export: true,
      export_names: ["experiment-01-reviewed"],
      disclosures: ["geometry", "source_names", "previews", "measurements", "provenance"],
    })));
  });

  it("clears validation and all proposed grants when the exact source changes", async () => {
    const execute = vi.fn().mockResolvedValue(validation);
    const { rerender, props } = renderPanel(bridge(execute));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow durable recipe runs and result reads"));
    fireEvent.click(screen.getByLabelText("Disclose provenance"));

    const nextSource = { ...source, id: "f".repeat(32), sha256: "1".repeat(64), name: "Other source" };
    rerender(<ResearchAgentPanel {...props} source={nextSource} />);
    await waitFor(() => expect(screen.queryByLabelText("Exact recipe validation")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Allow durable recipe runs and result reads")).not.toBeChecked();
    expect(screen.getByLabelText("Disclose provenance")).not.toBeChecked();
    expect(screen.queryByLabelText("Confirm exact agent policy")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
  });

  it("requires validation and a new grant click after the displayed crop changes", async () => {
    const execute = vi.fn().mockResolvedValue(validation);
    const createAgentAccess = vi.fn().mockResolvedValue(null);
    const { rerender, props } = renderPanel(bridge(execute, createAgentAccess));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(createAgentAccess).toHaveBeenCalledTimes(1));

    const nextSelection = { ...selection, x: 4 };
    execute.mockResolvedValue({ ...validation, selection: nextSelection });
    rerender(<ResearchAgentPanel {...props} selection={nextSelection} />);
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    expect(createAgentAccess).toHaveBeenCalledTimes(1);
    await screen.findByLabelText("Exact recipe validation");
    expect(createAgentAccess).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(createAgentAccess).toHaveBeenCalledTimes(2));
    expect(createAgentAccess).toHaveBeenLastCalledWith(expect.objectContaining({ selection: nextSelection }));
  });

  it("discards an earlier scope check and retries a failed check before enabling the grant", async () => {
    let finishOldCheck!: (value: typeof validation) => void;
    const nextSelection = { ...selection, x: 4 };
    const updatedValidation = { ...validation, selection: nextSelection };
    const execute = vi.fn()
      .mockImplementationOnce(() => new Promise<typeof validation>(resolve => { finishOldCheck = resolve; }))
      .mockRejectedValueOnce(new Error("Scope check unavailable."))
      .mockResolvedValueOnce(updatedValidation);
    const create = vi.fn().mockResolvedValue(null);
    const { props, rerender } = renderPanel(bridge(execute, create));
    rerender(<ResearchAgentPanel {...props} selection={nextSelection} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Scope check unavailable.");
    await act(async () => finishOldCheck(validation));
    const grant = screen.getByRole("button", { name: /Grant selected access/ });
    expect(grant).toBeDisabled();
    expect(screen.queryByLabelText("Exact recipe validation")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry scope check" }));
    await waitFor(() => expect(grant).toBeEnabled());
    expect(execute).toHaveBeenLastCalledWith("validate_recipe", { source_id: source.id, selection: nextSelection, recipe });
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(grant);
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ selection: nextSelection }));
  });

  it("does not present an earlier access receipt as the changed policy", async () => {
    let finishGrant!: (value: ResearchAgentAccessReceipt) => void;
    const createAgentAccess = vi.fn(() => new Promise<ResearchAgentAccessReceipt>((resolve) => { finishGrant = resolve; }));
    renderPanel(bridge(vi.fn().mockResolvedValue(validation), createAgentAccess));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow display-only recipe previews"));
    fireEvent.click(screen.getByLabelText("Allow durable recipe runs and result reads"));
    fireEvent.click(screen.getByLabelText("Disclose previews"));
    fireEvent.click(screen.getByLabelText("Disclose measurements"));
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    fireEvent.click(screen.getByLabelText("Disclose geometry"));
    finishGrant(receipt);
    await waitFor(() => expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeEnabled());
    expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument();
    expect(createAgentAccess).toHaveBeenCalledTimes(1);
  });
  it("requires explicit image channels, disclosures and numeric experiment bounds before a v3 grant", async () => {
    const v3Receipt = { ...receipt, schema: "loci.agent-policy/v3" as const, plugin_filename: "plugin/plugin.json",
      disclosures: ["geometry", "provenance", "agent_metadata", "previews"],
      operations: ["inspect_source", "validate_recipe", "analysis_context", "preview_recipe",
        "source_image", "source_display", "set_source_display", "export_vision_handoff"] };
    const createAgentAccess = vi.fn().mockResolvedValue(v3Receipt);
    renderPanel(bridge(vi.fn().mockResolvedValue(validation), createAgentAccess));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow source images for vision analysis"));
    fireEvent.click(screen.getByLabelText("Allow reversible channel display changes"));
    fireEvent.click(screen.getByLabelText("Allow bounded recipe exploration"));
    fireEvent.click(screen.getByLabelText("Allow display-only recipe previews"));
    const grant = screen.getByRole("button", { name: /Grant selected access/ });
    expect(grant).toBeDisabled();
    for (const name of v3Receipt.disclosures) fireEvent.click(screen.getByLabelText(`Disclose ${name}`));
    fireEvent.click(screen.getByLabelText("Grant display channel 1"));
    fireEvent.change(screen.getByLabelText("Minimum size lower bound"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Minimum size upper bound"), { target: { value: "3" } });
    expect(grant).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Minimum size upper bound"), { target: { value: "8" } });
    expect(grant).toBeEnabled();
    fireEvent.click(screen.getByLabelText("Allow local vision handoff export"));
    expect(grant).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Exact vision handoff names"), { target: { value: "candidate.loci-vision" } });
    expect(grant).toBeEnabled();
    fireEvent.click(grant);
    await screen.findByLabelText("Created agent access receipt");
    expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      allow_run: false, allow_export: false, interactive: { allow_image: true, allow_display: true,
        allow_handoff: true, channels: [0], handoff_names: ["candidate.loci-vision"],
        parameters: { min_size: { min: 0, max: 8 } } },
    }));
    fireEvent.click(screen.getByLabelText("Grant display channel 2"));
    expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument();
  });

  it.each([
    { schema: "loci.agent-policy/v1", permission_mode: "ask_approval" },
    { schema: "loci.agent-policy/v5", permission_mode: undefined },
    { schema: "loci.agent-policy/v5", permission_mode: "full_access" },
  ] as const)("rejects a receipt that cannot confirm the requested approval mode: %j", async (returnedMode) => {
    const errors: string[] = [];
    const onCreated = vi.fn();
    render(<ResearchAgentPanel api={bridge(vi.fn().mockResolvedValue(validation), vi.fn().mockResolvedValue({ ...receipt, ...returnedMode }))}
      source={source} selection={selection} recipe={recipe} busy={false} onBusyChange={vi.fn()} onCreated={onCreated}
      report={async <T,>(work: () => Promise<T>) => {
        try { return await work(); } catch (error) { errors.push((error as Error).message); return undefined; }
      }} />);
    fireEvent.change(screen.getByLabelText("Session permission mode"), { target: { value: "ask_approval" } });
    fireEvent.click(screen.getByText("Customize permissions"));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow display-only recipe previews"));
    fireEvent.click(screen.getByLabelText("Allow durable recipe runs and result reads"));
    fireEvent.click(screen.getByLabelText("Disclose previews"));
    fireEvent.click(screen.getByLabelText("Disclose measurements"));
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(errors).toEqual([expect.stringContaining("receipt did not match")]));
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument();
  });

  it("supports explicit permission_mode selection and shows bundle ready as not connected", async () => {
    const v5Receipt: ResearchAgentAccessReceipt = {
      ...receipt,
      schema: "loci.agent-policy/v5",
      permission_mode: "ask_approval",
    };
    const createAgentAccess = vi.fn().mockResolvedValue(v5Receipt);
    const onCreated = vi.fn();
    render(
      <ResearchAgentPanel
        api={bridge(vi.fn().mockResolvedValue(validation), createAgentAccess)}
        source={source}
        selection={selection}
        recipe={recipe}
        report={async <T,>(work: () => Promise<T>) => work()}
        busy={false}
        onBusyChange={vi.fn()}
        onCreated={onCreated}
      />,
    );
    fireEvent.change(screen.getByLabelText("Session permission mode"), {
      target: { value: "ask_approval" },
    });
    fireEvent.click(screen.getByText("Customize permissions"));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow display-only recipe previews"));
    fireEvent.click(screen.getByLabelText("Allow durable recipe runs and result reads"));
    fireEvent.click(screen.getByLabelText("Disclose previews"));
    fireEvent.click(screen.getByLabelText("Disclose measurements"));
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    const readyCard = await screen.findByLabelText("Created agent access receipt");
    expect(createAgentAccess).toHaveBeenCalledWith(
      expect.objectContaining({ permission_mode: "ask_approval" }),
    );
    expect(readyCard).toHaveTextContent("Waiting for your assistant");
    expect(within(readyCard).getByRole("button", { name: "Copy prompt" })).toBeVisible();
    expect(onCreated).toHaveBeenCalledOnce();
  });

});

it("points file-based vision clients to Agent and keeps source fingerprints in a closed record", () => {
  renderPanel(bridge(vi.fn()));
  fireEvent.change(screen.getByLabelText("Assistant client"), { target: { value: "web" } });
  expect(screen.getByText(/attach them to your chat/)).toBeVisible();
  expect(screen.queryByLabelText("Assistant access level")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Assistant client"), { target: { value: "codex" } });
  expect(screen.queryByText(/Display → Export vision handoff/)).not.toBeInTheDocument();
  const scope = screen.getByLabelText("Exact agent source and scope");
  const fingerprint = within(scope).getByText(source.sha256);
  expect(fingerprint).not.toBeVisible();
  fireEvent.click(within(scope).getByText("Technical record"));
  expect(fingerprint).toBeVisible();
});

describe("PUMA assistant access", () => {
  const id = "puma-tissue-cpu";
  const plane = { x: 0, y: 0, width: 1024, height: 1024, c: 0, z: 1, t: 2, level: 0 };
  const rgba: ResearchSource = { ...source, source_kind: "native", metadata: {
    selected_series: 3, dimensions: { x: 1024, y: 1024, c: 1, s: 4, z: 2, t: 3 },
    sample_semantics: "RGBA", channel_dtypes: ["uint8"],
  } };
  const read = { summary: "Inspect", mutates: false, agent_execution: "read" } as const;
  const task = { summary: "Run", mutates: true, agent_execution: "task" } as const;
  const operations = {
    classical_run: task, task_preview_get: read, tissue_model_profiles: read,
    tissue_model_status: read, tissue_model_preview: task, tissue_model_run: task,
  };
  const contract = "5".repeat(64);
  function profiles() {
    return { profiles: [{
      profile: {
        schema: "loci.tissue-model-profile/v1", id, contract_sha256: contract,
        model: { sha256: PUMA_CONVERTED_WEIGHTS_SHA256, bytes: 185432060, conversion_receipt_sha256: PUMA_CONVERSION_RECEIPT_SHA256 },
        input: { rgb_policy: "puma-first-three-samples", maximum_context_edge: 1024 },
        resources: { minimum_working_bytes: 2 * 1024 ** 3, maximum_working_bytes: 8 * 1024 ** 3 },
        selected_compartment: { class_id: 4, name: "epidermis" }, runtime: { device: "cpu" },
      },
      runtime: { status: "metadata-matches-unverified", runtime_import_verified: false,
        technical_compatibility_verified: false, missing: [], mismatched: [] },
      store: { schema: "loci.puma-store-status/v1", profile_id: id, profile_contract_sha256: contract,
        weights_sha256: PUMA_CONVERTED_WEIGHTS_SHA256, weights_bytes: 185432060,
        conversion_receipt_sha256: PUMA_CONVERSION_RECEIPT_SHA256, state: "provisioned-unverified",
        provisioned: true, files_verified: false, runtime_compatibility: "not-established",
        scientific_qualification: "not-established", model_execution_performed: false, execution_authority: false },
    }] };
  }
  afterEach(() => vi.unstubAllGlobals());

  async function setup(image = rgba, selection: ResearchSelection = plane, catalog = profiles()) {
    vi.stubGlobal("crypto", webcrypto);
    const create = vi.fn().mockResolvedValue(null);
    const status = vi.fn().mockResolvedValue(catalog);
    const install = vi.fn(), browse = vi.fn(), errors = vi.fn(), created = vi.fn();
    const props = {
      api: { ...bridge(vi.fn().mockResolvedValue({ ...validation, selection }), create),
        tissueModelProfiles: status, downloadOriginalTissueModel: install },
      source: image, selection, recipe: { ...recipe, measurement_channels: [0] }, operations,
      busy: false, onBusyChange: vi.fn(), onChooseZooModel: browse, onCreated: created,
      report: async <T,>(work: () => Promise<T>) => {
        try { return await work(); } catch (error) { errors(error); }
      },
    };
    const view = render(<ResearchAgentPanel {...props} />);
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "analyze" } });
    await screen.findByLabelText("Exact recipe validation");
    const grant = screen.getByRole("button", { name: /Grant selected access/ });
    const choose = () => {
      fireEvent.click(screen.getByText("Share an image model"));
      fireEvent.change(screen.getByLabelText("Model Zoo"), { target: { value: id } });
    };
    return { ...view, props, create, status, install, browse, grant, choose, errors, created };
  }

  it("keeps ordinary Analyze ungranted, then confirms a single declared H&E output and exact receipt", async () => {
    const { create, status, install, grant, choose, errors, created } = await setup();
    expect(status).not.toHaveBeenCalled();
    fireEvent.click(grant);
    await waitFor(() => expect(grant).toBeEnabled());
    expect(create.mock.calls[0][0].actions).toEqual(["classical_run", "task_preview_get"]);
    expect(create.mock.calls[0][0]).not.toHaveProperty("tissue_model");
    choose();
    const add = await screen.findByText("Confirm H&E and add PUMA");
    expect(status).toHaveBeenCalledOnce();
    expect(install).not.toHaveBeenCalled();
    const width = screen.getByLabelText("PUMA output Width");
    fireEvent.change(width, { target: { value: "" } });
    expect(add).toBeDisabled();
    fireEvent.keyDown(width, { key: "Escape" });
    expect(width).toHaveValue("1024");
    fireEvent.change(screen.getByLabelText("PUMA output X offset"), { target: { value: "64" } });
    expect(add).toBeDisabled();
    fireEvent.change(width, { target: { value: "512" } });
    fireEvent.change(screen.getByLabelText("PUMA output Height"), { target: { value: "512" } });
    fireEvent.click(add);
    expect(screen.getByText("PUMA output (H&E)").nextElementSibling).toHaveTextContent("512 × 512 px");
    const response = (request: ResearchAgentAccessRequest): ResearchAgentAccessReceipt => ({
      ...receipt, schema: "loci.agent-policy/v6", plugin_filename: "plugin/plugin.json", selection: plane,
      disclosures: request.disclosures, actions: Object.keys(operations).sort(), export_scope: "listed",
      sources: [{ id: source.id, sha256: source.sha256 }], tissue_model: request.tissue_model,
      delegation: { id: "1".repeat(32), client_id: "codex", expires_at: null, result_scope: "granted-sources" },
      operations: [...receipt.operations, "agent_task_read", "agent_task_write", "analysis_context", "inspect_action",
        "review_history", "set_source_display", "source_display", "source_image", "study_results", "submit_action", "validate_action"],
    });
    create.mockImplementationOnce((request: ResearchAgentAccessRequest) => ({
      ...response(request), tissue_model: { ...request.tissue_model, output_selection: plane },
    })).mockImplementationOnce(response);
    fireEvent.click(grant);
    await waitFor(() => expect(errors).toHaveBeenCalledOnce());
    expect(created).not.toHaveBeenCalled();
    const request = create.mock.calls[1][0];
    expect(request).not.toHaveProperty("zoo_models");
    expect(request).not.toHaveProperty("source_scope");
    expect(request).toMatchObject({
      allow_run: true, allow_preview: true, selection: plane, actions: Object.keys(operations).sort(),
      tissue_model: { source_id: source.id, source_sha256: source.sha256, series: 3, context_selection: plane,
        output_selection: { ...plane, x: 64, width: 512, height: 512 }, declared_stain: "hematoxylin-eosin",
        rgb_policy: "puma-first-three-samples", profile_id: id, weights_sha256: PUMA_CONVERTED_WEIGHTS_SHA256,
        profile_contract_sha256: contract, runtime_contract_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        working_bytes: 4 * 1024 ** 3 },
    });
    fireEvent.click(grant);
    expect(await screen.findByLabelText("Created agent access receipt")).toBeVisible();
    expect(created).toHaveBeenCalledOnce();
  });

  it.each(["missing", "runtime", "changed files"])("withholds an unready installation (%s)", async reason => {
    const catalog = profiles(), entry = catalog.profiles[0];
    if (reason === "missing") Object.assign(entry.store, { provisioned: false, state: "missing" });
    if (reason === "runtime") entry.runtime.status = "mismatch";
    if (reason === "changed files") {
      Object.assign(entry.store, { weights_sha256: "0".repeat(64) });
      Object.assign(entry.profile.model, { sha256: "0".repeat(64) });
    }
    const { choose, browse, install } = await setup(rgba, plane, catalog);
    choose();
    fireEvent.click(await screen.findByText("Set up in Model Zoo"));
    expect(browse).toHaveBeenCalledWith(id);
    expect(install).not.toHaveBeenCalled();
    expect(screen.queryByText("Confirm H&E and add PUMA")).toBeNull();
  });

  it.each(["crop", "stack", "scalar", "study"])("never expands an incompatible %s grant", async reason => {
    const { status, choose } = await setup(reason === "scalar" ? source : rgba,
      reason === "crop" ? { ...plane, width: 512 } : reason === "stack" ? { ...plane, z_stop: 2 } : plane);
    if (reason === "study") fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "full" } });
    choose();
    expect(screen.getByText(/Select the full plane|one native level-0|native 8-bit RGB|Confirm this specimen on a single/)).toBeVisible();
    expect(status).not.toHaveBeenCalled();
    expect(screen.queryByText("Confirm H&E and add PUMA")).toBeNull();
  });

  it("disables a selected model when permissions narrow and clears the declaration on source change", async () => {
    const { choose, grant, props, rerender } = await setup();
    choose();
    fireEvent.click(await screen.findByText("Confirm H&E and add PUMA"));
    const permission = screen.getByLabelText("Session permission mode");
    fireEvent.change(permission, { target: { value: "inspect_only" } });
    expect(grant).toBeDisabled();
    fireEvent.change(permission, { target: { value: "ask_approval" } });
    expect(grant).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Agent memory MiB"), { target: { value: "1024" } });
    expect(grant).toBeDisabled();
    rerender(<ResearchAgentPanel {...props} source={{ ...rgba, sha256: "7".repeat(64) }} />);
    expect(screen.queryByText("PUMA output (H&E)")).toBeNull();
  });

  it("removes PUMA permissions with the model even when the catalogue also lists it", async () => {
    const { choose, props, rerender, create, grant } = await setup();
    const model = { id, sha256: PUMA_CONVERTED_WEIGHTS_SHA256, declaration: "hematoxylin-eosin" } as const;
    rerender(<ResearchAgentPanel {...props} operations={{
      ...operations, tissue_model_preview: { ...task, agent_models: [model] },
    }} />);
    choose();
    expect(screen.getAllByRole("option", { name: /PUMA/ })).toHaveLength(1);
    fireEvent.click(await screen.findByText("Confirm H&E and add PUMA"));
    fireEvent.click(screen.getByRole("button", { name: /Remove PUMA/ }));
    fireEvent.click(grant);
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const request = create.mock.calls[0][0];
    expect(request).not.toHaveProperty("tissue_model");
    expect(request).not.toHaveProperty("zoo_models");
    expect(request.actions).toEqual(["classical_run", "task_preview_get"]);
  });
});

describe("explicit shared 3D grants", () => {
  const fullSelection: ResearchSelection = { ...selection, x: 0, y: 0, width: 32, height: 32, z: 0, z_stop: 4 };
  const fullValidation = { ...validation, selection: fullSelection };
  const sceneReceipt: ResearchAgentAccessReceipt = {
    ...receipt, schema: "loci.agent-policy/v7", plugin_filename: "plugin/plugin.json", selection: fullSelection,
    volume_views: { read: true, write: false, image: false, fields: [] },
    disclosures: ["geometry", "provenance", "agent_metadata"],
    operations: ["inspect_source", "validate_recipe", "analysis_context", "volume_view", "volume_view_request_status", "cancel_volume_view_request"],
  };
  const discloseScene = () => {
    for (const name of ["geometry", "provenance", "agent_metadata"]) fireEvent.click(screen.getByLabelText(`Disclose ${name}`));
  };

  it("starts independently denied and existing image grants never enable it", () => {
    renderPanel(bridge(vi.fn()));
    expect(screen.getByLabelText("Allow shared 3D scene inspection")).not.toBeChecked();
    expect(screen.getByLabelText("Allow changes to selected 3D view settings")).toBeDisabled();
    expect(screen.getByLabelText("Allow images from the live 3D workspace")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Allow source images for vision analysis"));
    fireEvent.click(screen.getByLabelText("Allow reversible channel display changes"));
    expect(screen.getByLabelText("Allow shared 3D scene inspection")).not.toBeChecked();
    expect(screen.getByLabelText("Allow images from the live 3D workspace")).not.toBeChecked();
  });
  it("blocks a cropped or partial Z scope rather than expanding it implicitly", async () => {
    const createAgentAccess = vi.fn();
    renderPanel(bridge(vi.fn().mockResolvedValue(validation), createAgentAccess));
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow shared 3D scene inspection")); discloseScene();
    expect(screen.getByText(/Select the full native XY and Z volume/)).toBeVisible();
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    expect(screen.getByLabelText("Agent source access")).toHaveValue("selected");
    expect(createAgentAccess).not.toHaveBeenCalled();
  });
  it("creates an inspect-only scene grant without image, write or scientific execution authority", async () => {
    const createAgentAccess = vi.fn().mockResolvedValue(sceneReceipt);
    renderPanel(bridge(vi.fn().mockResolvedValue(fullValidation), createAgentAccess), source, fullSelection);
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow shared 3D scene inspection")); discloseScene();
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    expect(await screen.findByLabelText("Created agent access receipt")).toHaveTextContent("Waiting for your assistant");
    expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      selection: fullSelection, allow_run: false, allow_preview: false, allow_export: false,
      volume_views: { read: true, write: false, image: false, fields: [] },
    }));
    const request = createAgentAccess.mock.calls[0][0];
    expect(request).not.toHaveProperty("interactive"); expect(request).not.toHaveProperty("delegation"); expect(request).not.toHaveProperty("source_scope");
  });
  it("requires explicit write fields and previews disclosure before granting live captures", async () => {
    const combined: ResearchAgentAccessReceipt = { ...sceneReceipt,
      volume_views: { read: true, write: true, image: true, fields: ["camera", "crosshair_source_xyz"] },
      disclosures: [...sceneReceipt.disclosures, "previews"], operations: [...sceneReceipt.operations, "set_volume_view", "volume_view_image"],
    };
    const createAgentAccess = vi.fn().mockResolvedValue(combined);
    renderPanel(bridge(vi.fn().mockResolvedValue(fullValidation), createAgentAccess), source, fullSelection);
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow shared 3D scene inspection")); discloseScene();
    fireEvent.click(screen.getByLabelText("Allow changes to selected 3D view settings"));
    const grant = screen.getByRole("button", { name: /Grant selected access/ });
    expect(grant).toBeDisabled(); expect(screen.getByText(/Select at least one 3D view setting/)).toBeVisible();
    fireEvent.click(screen.getByLabelText("Camera")); fireEvent.click(screen.getByLabelText("Crosshair"));
    expect(grant).toBeEnabled();
    fireEvent.click(screen.getByLabelText("Allow images from the live 3D workspace"));
    expect(grant).toBeDisabled(); expect(screen.getByText(/actual live GUI panes/)).toBeVisible();
    fireEvent.click(screen.getByLabelText("Disclose previews")); fireEvent.click(grant);
    await screen.findByLabelText("Created agent access receipt");
    expect(createAgentAccess).toHaveBeenCalledWith(expect.objectContaining({ volume_views: combined.volume_views, allow_run: false }));
    expect(screen.getByLabelText("Allow source images for vision analysis")).not.toBeChecked();
  });
  it("clears dependent grants when scene inspection is removed, and clears them on source change", () => {
    const { props, rerender } = renderPanel(bridge(vi.fn()), source, fullSelection);
    const read = screen.getByLabelText("Allow shared 3D scene inspection");
    fireEvent.click(read); fireEvent.click(screen.getByLabelText("Allow changes to selected 3D view settings"));
    fireEvent.click(screen.getByLabelText("Camera")); fireEvent.click(screen.getByLabelText("Allow images from the live 3D workspace"));
    fireEvent.click(read);
    expect(screen.getByLabelText("Allow changes to selected 3D view settings")).not.toBeChecked();
    expect(screen.getByLabelText("Allow images from the live 3D workspace")).not.toBeChecked();
    fireEvent.click(read); fireEvent.click(screen.getByLabelText("Allow changes to selected 3D view settings"));
    expect(screen.getByLabelText("Camera")).not.toBeChecked();
    rerender(<ResearchAgentPanel {...props} source={{ ...source, sha256: "f".repeat(64) }} />);
    expect(screen.getByLabelText("Allow shared 3D scene inspection")).not.toBeChecked();
  });
  it.each([
    { schema: "loci.agent-policy/v5" as const },
    { volume_views: undefined },
    { volume_views: { read: true, write: true, image: false, fields: ["camera"] as ["camera"] } },
  ])("rejects a receipt that does not confirm the exact independent grant %#", async (returned) => {
    const errors: string[] = [];
    const { props, rerender } = renderPanel(bridge(vi.fn().mockResolvedValue(fullValidation), vi.fn().mockResolvedValue({ ...sceneReceipt, ...returned })), source, fullSelection);
    rerender(<ResearchAgentPanel {...props} report={async <T,>(work: () => Promise<T>) => {
      try { return await work(); } catch (error) { errors.push((error as Error).message); return undefined; }
    }} />);
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow shared 3D scene inspection")); discloseScene();
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(errors).toEqual([expect.stringContaining("receipt did not match")]));
    expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument();
  });
  it("does not display a completed receipt after the user changes 3D grants during bundle creation", async () => {
    let finish!: (value: ResearchAgentAccessReceipt) => void;
    const createAgentAccess = vi.fn(() => new Promise<ResearchAgentAccessReceipt>((resolve) => { finish = resolve; }));
    const { props } = renderPanel(bridge(vi.fn().mockResolvedValue(fullValidation), createAgentAccess), source, fullSelection);
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByLabelText("Allow shared 3D scene inspection")); discloseScene();
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    fireEvent.click(screen.getByLabelText("Allow images from the live 3D workspace"));
    finish(sceneReceipt);
    await waitFor(() => expect(props.onBusyChange).toHaveBeenLastCalledWith(false));
    expect(createAgentAccess).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("Created agent access receipt")).not.toBeInTheDocument();
  });
  it("keeps shared 3D access off when applying an existing access preset", async () => {
    renderPanel(bridge(vi.fn().mockResolvedValue(fullValidation)), source, fullSelection);
    fireEvent.click(screen.getByLabelText("Allow shared 3D scene inspection"));
    fireEvent.click(screen.getByLabelText("Allow changes to selected 3D view settings"));
    fireEvent.click(screen.getByLabelText("Camera"));
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "inspect" } });
    await screen.findByLabelText("Exact recipe validation");
    fireEvent.click(screen.getByText("Customize permissions"));
    expect(screen.getByLabelText("Allow shared 3D scene inspection")).not.toBeChecked();
    expect(screen.getByLabelText("Allow changes to selected 3D view settings")).not.toBeChecked();
    expect(screen.getByLabelText("Allow images from the live 3D workspace")).not.toBeChecked();
  });
});

it("grants the selected Antigravity workspace without changing its permission set", async () => {
  const minimal: ResearchAgentAccessReceipt = { ...receipt, operations: ["inspect_source", "validate_recipe"], disclosures: [],
    antigravity_workspace: "antigravity-workspace", antigravity_config_filename: "antigravity-workspace/.agents/mcp_config.json",
    verification_prompt: "Use this Loci workspace to inspect the selected source." };
  const create = vi.fn().mockResolvedValue(minimal);
  const { props, rerender } = renderPanel(bridge(vi.fn().mockResolvedValue(validation), create));
  fireEvent.change(screen.getByLabelText("Assistant client"), { target: { value: "antigravity" } });
  await screen.findByLabelText("Exact recipe validation");
  fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
  const connection = await screen.findByLabelText("Created agent access receipt");
  for (const busy of [true, false]) rerender(<ResearchAgentPanel {...props} busy={busy} />);
  expect(screen.getAllByLabelText("Created agent access receipt")).toHaveLength(1);
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ client: "antigravity", allow_run: false, disclosures: [] }));
  expect(within(connection).getByRole("heading")).toHaveTextContent("Waiting for your assistant");
  const firstPrompt = within(connection).getByLabelText("First prompt");
  expect(firstPrompt).toHaveValue(minimal.verification_prompt);
  expect(firstPrompt).not.toBeVisible();
  fireEvent.click(within(connection).getByText("View first prompt"));
  expect(firstPrompt).toBeVisible();
  expect(screen.getByLabelText("Assistant access level")).not.toBeVisible();
  fireEvent.click(screen.getByText("Create another grant"));
  expect(screen.getByLabelText("Assistant access level")).toBeVisible();
});

it("uses the live session's declared client, exact study and grant when checking a connection", async () => {
  const scope = sessionFixture as unknown as NonNullable<ResearchSnapshot["agent_sessions"]>;
  const check = vi.fn().mockResolvedValue(undefined);
  const open = vi.fn();
  const options = { receipt, client: "codex", onCheck: check, onOpenWorkspace: open };
  const { rerender } = render(<AgentConnectionReceipt {...options} sessions={scope} />);
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByText(/No active session for this setup/);
  expect(check).toHaveBeenCalledOnce();
  const live = { ...scope.sessions[0], project_id: receipt.project_id, policy_sha256: receipt.policy_sha256, client_id: "antigravity-client" };
  rerender(<AgentConnectionReceipt {...options} sessions={{ ...scope, sessions: [live] }} />);
  expect(screen.queryByLabelText("First prompt")).not.toBeInTheDocument();
  expect(screen.getByRole("heading")).toHaveTextContent("Antigravity connected");
  fireEvent.click(screen.getByRole("button", { name: "View agent workspace" }));
  expect(open).toHaveBeenCalledOnce();
  rerender(<AgentConnectionReceipt {...options} sessions={{ ...scope, sessions: [live], policies: [{ ...scope.policies[0],
    project_id: receipt.project_id, policy_sha256: receipt.policy_sha256, revoked: true }] }} />);
  expect(screen.getByRole("heading")).toHaveTextContent("Access revoked");
  expect(screen.queryByRole("button", { name: "Copy prompt" })).toBeNull();
});

it("adds only the chosen immutable Cells table to the grant and clears it on a preset change", async () => {
  const digest = "a".repeat(64);
  const tableId = digest.slice(0, 32);
  const create = vi.fn().mockResolvedValue(null);
  const execute = vi.fn(async (operation: string) => operation === "experiment_observations_list"
    ? { offset: 0, limit: 50, total: 1, tables: [{ table_id: tableId, report_hash: digest, total: 205, created_at: "2026-11-28" }] }
    : validation);
  const { props, rerender } = renderPanel(bridge(execute, create));
  rerender(<ResearchAgentPanel {...props} operations={{
    experiment_observations_get: { summary: "Cells", mutates: false, agent_execution: "read" },
    correction_info: { summary: "Inspect", mutates: false, agent_execution: "read" },
  }} />);
  const preset = screen.getByLabelText("Assistant access level");
  fireEvent.change(preset, { target: { value: "full" } });
  const grant = screen.getByRole("button", { name: /Grant selected access/ });
  await waitFor(() => expect(grant).toBeEnabled());
  fireEvent.click(grant);
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0][0].actions).toEqual(["correction_info"]);
  expect(create.mock.calls[0][0]).not.toHaveProperty("saved_table_sha256");
  fireEvent.click(screen.getByRole("button", { name: "Choose saved Cells table" }));
  await screen.findByRole("option", { name: new RegExp(tableId) });
  const select = screen.getByRole("combobox", { name: "Saved Cells table" });
  expect(select).toHaveValue("");
  fireEvent.change(select, { target: { value: tableId } });
  expect(screen.getByText(/Share object labels/)).toBeVisible();
  fireEvent.click(grant);
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1][0]).toMatchObject({saved_table_sha256: digest, actions: ["correction_info", "experiment_observations_get"]});
  fireEvent.change(preset, { target: { value: "inspect" } });
  await waitFor(() => expect(grant).toBeEnabled());
  fireEvent.click(grant);
  await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
  expect(create.mock.calls[2][0]).not.toHaveProperty("saved_table_sha256");
});

describe("Saved Cells table only", () => {
  const digest = "a".repeat(32) + "b".repeat(32);
  const tableId = digest.slice(0, 32);
  const policyHash = "d".repeat(64);
  const operations: ResearchSnapshot["operations"] = {
    experiment_observations_get: { summary: "Cells", mutates: false, agent_execution: "read" },
    correction_info: { summary: "Correction", mutates: false, agent_execution: "read" },
    classical_run: { summary: "Run", mutates: true, agent_execution: "task" },
  };
  const tableReceipt = {
    schema: "loci.agent-policy/v10", policy_sha256: policyHash, project_id: "e".repeat(32),
    delegation: { id: "f".repeat(32), client_id: "codex", result_scope: "saved-table", expires_at: null },
    saved_table_sha256: digest, permission_mode: "inspect_only", disclosures: ["measurements"],
    operations: ["inspect_action", "validate_action"], actions: ["experiment_observations_get"],
    policy_filename: "agent-policy.json", config_filename: "mcp-config.json", plugin_filename: "plugin/plugin.json",
    codex_workspace: "codex-workspace", codex_config_filename: "codex-workspace/.codex/config.toml",
    verification_prompt: `Verify ${policyHash} and ${digest} then call validate_action for experiment_observations_get.`,
  };

  function setup(changes = {}) {
    const execute = vi.fn().mockResolvedValue({ offset: 0, limit: 50, total: 1,
      tables: [{ table_id: tableId, report_hash: digest, total: 205, created_at: "2026-11-28" }] });
    const create = vi.fn().mockResolvedValue({ ...tableReceipt, ...changes });
    const onCreated = vi.fn();
    const error = vi.fn();
    const report = async <T,>(work: () => Promise<T>) => {
      try { return await work(); } catch (reason) { error(reason); }
    };
    render(<ResearchAgentPanel api={bridge(execute, create)} source={source} recipe={recipe} selection={selection}
      report={report} busy={false} configurationValid={false} onBusyChange={vi.fn()} onCreated={onCreated}
      operations={operations} imageTools={() => <span>Image tools</span>} />);
    const preset = screen.getByLabelText("Assistant access level");
    fireEvent.change(preset, { target: { value: "full" } });
    fireEvent.change(preset, { target: { value: "saved-table-only" } });
    return { execute, create, error, onCreated, preset };
  }

  it("grants only the chosen table without a valid image recipe or any prior full-study choices", async () => {
    const { execute, create, onCreated, preset } = setup();
    const grant = screen.getByRole("button", { name: "Grant selected access to saved Cells table" });
    expect(grant).toBeDisabled();
    expect(screen.queryByLabelText("Session permission mode")).toBeNull();
    expect(screen.queryByText("Image tools")).toBeNull();
    expect(screen.queryByText(source.name)).toBeNull();
    expect(screen.queryByText("Customize permissions")).toBeNull();
    expect(screen.getByText(/No images, names, geometry/)).toBeVisible();
    await screen.findByRole("option", { name: new RegExp(tableId) });
    expect(execute).toHaveBeenCalledExactlyOnceWith("experiment_observations_list", { offset: 0, limit: 50 });
    const choose = () => fireEvent.change(screen.getByLabelText("Saved Cells table"), { target: { value: tableId } });
    choose();
    expect(grant).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Assistant client"), { target: { value: "claude" } });
    expect(grant).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Assistant client"), { target: { value: "codex" } });
    await screen.findByRole("option", { name: new RegExp(tableId) });
    choose();
    fireEvent.click(grant);
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledExactlyOnceWith({
      preset: "saved-table-only", client: "codex", saved_table_sha256: digest, expires_at: null,
      limits: { cpu_seconds: 300, memory_bytes: 4096 * 1024 ** 2, concurrency: 1 },
    });
    expect(screen.getByLabelText("First prompt")).toHaveValue(tableReceipt.verification_prompt);
    expect(screen.getByText(tableId)).toBeVisible();
    expect(screen.getByText("Table SHA-256")).toBeInTheDocument();
    expect(screen.queryByText("Recipe SHA-256")).toBeNull();
    expect(preset).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create another grant" }));
    expect(screen.getByRole("button", { name: /Grant selected access/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Assistant access level"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Disclose source_names")).not.toBeChecked();
    expect(screen.getByLabelText("Agent source access")).toHaveValue("selected");
  });

  it.each([
    { saved_table_sha256: tableId + "0".repeat(32) },
    { operations: [...tableReceipt.operations, "study_results"] },
    { disclosures: ["measurements", "source_names"] },
    { source_id: source.id },
    { actions: ["experiment_observations_get", "model_list"] },
  ])("discards a stale or broader receipt %o", async changes => {
    const { error, onCreated } = setup(changes);
    await screen.findByRole("option", { name: new RegExp(tableId) });
    fireEvent.change(screen.getByLabelText("Saved Cells table"), { target: { value: tableId } });
    fireEvent.click(screen.getByRole("button", { name: /Grant selected access/ }));
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.objectContaining({
      message: "The grant did not match the selected read-only Cells table.",
    })));
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("First prompt")).toBeNull();
  });
});
