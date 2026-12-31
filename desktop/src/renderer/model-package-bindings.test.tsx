// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import ResearchWorkbench from "./ResearchWorkbench";
import { modelBindings, modelScaleIssue, sourceModelScale } from "./model-package-bindings";

const dimensions = { x: 128, y: 128, t: 1, c: 2, z: 1, s: 1 };
const source: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), name: "Test.tif", source_kind: "native",
  metadata: {
    dimensions, channel_names: ["A", "B"], sample_semantics: "scalar",
    levels: [
      { index: 0, dimensions, calibration: { axes: "ZYX", spacing: [3, 0.5, 0.25], unit: "µm" } },
      { index: 1, dimensions: { ...dimensions, x: 64, y: 64 }, calibration: null },
    ],
  },
};
const tensor = { axes: "BCYX", shape: [1, 2, 64, 32], scale_yx: [1, 0.5], scale_unit: "um" };
const model = {
  model_id: "c".repeat(32),
  reference_qualification: { compatible: true },
  availability: { state: "ready" },
  package: {
    id: "test", version: "1", schema_version: "loci.model-package/1",
    input: { ...tensor, id: "raw", channels: [{ name: "first", source_index: 1 }, { name: "second", source_index: 3 }] },
    output: { ...tensor, id: "predictions", channels: [{ name: "edge", source_index: 1 }, { name: "inside", source_index: 0 }] },
  },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("resolves Y and X from the requested level only", () => {
  expect(sourceModelScale(source, 0)).toEqual({ y: 0.5, x: 0.25, unit: "um" });
  expect(sourceModelScale(source, 1)).toEqual({ y: 1, x: 1, unit: "pixel" });
  expect(sourceModelScale(source, 2)).toBeNull();
  expect(sourceModelScale({ ...source, source_kind: "medical" }, 0)).toBeNull();
  expect(modelScaleIssue({ y: 0.5, x: 0.25, unit: "um" }, sourceModelScale(source, 0))).toBeNull();
  expect(modelScaleIssue({ y: 0.5, x: 0.25, unit: "unsupported" }, sourceModelScale(source, 0)))
    .toContain("cannot be used for an override");
});

it("rejects ambiguous input slots, unavailable reference evidence and unusable output indices", () => {
  for (const key of ["input", "output"] as const) {
    const channels = model.package[key].channels.map((c, index) =>
      ({ ...c, source_index: key === "input" ? 1 : 4 + index }));
    expect(modelBindings({ ...model, package: { ...model.package, [key]: { ...model.package[key], channels } } }).issue).toBeTruthy();
  }
  expect(modelBindings({ ...model, reference_qualification: {} }).issue).toBeTruthy();
});

async function openModelPanel(importModel?: () => Promise<unknown>) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const snapshot = {
    project: { project_id: "test-study", title: "Test" }, sources: [source], jobs: [], samples: [],
    recipes: [], displays: [], selections: [], results: [], operations: {}, workspace: { revision: 1, closed_sources: [], hidden_results: [] },
  };
  const execute = vi.fn(async (op: string, _request: unknown) => {
    if (op === "model_list") return { models: [model] };
    if (op === "view") return { image: "data:image/png;base64,AAAA" };
    if (op === "model_preview") return {
      preview: { id: "e".repeat(32), preview_sha256: "f".repeat(64) }, overlay_png: "data:image/png;base64,AAAA",
    };
    return {};
  });
  const api = { importModel, execute, getSnapshot: async () => snapshot } as unknown as ResearchDesktopApi;
  render(<ResearchWorkbench api={api} onBack={vi.fn()} />);
  const navigation = await screen.findByRole("navigation", { name: "Task groups" });
  const tools = within(navigation.parentElement!);
  fireEvent.click(within(navigation).getByRole("button", { name: "Analyze" }));
  fireEvent.click(await tools.findByRole("combobox", { name: "Analyze tool" }));
  fireEvent.click(await tools.findByRole("option", { name: "Use a model" }));
  return execute;
}

it("applies a first picker import only after matching the qualified study copy", async () => {
  const package_sha256 = "d".repeat(64);
  const qualified = {
    ...model, package: { ...model.package, package_sha256 },
    reference_qualification: { compatible: true, package: { package_sha256 }, runtime: { package_sha256 } },
  };
  const pick = vi.fn(async () => qualified);
  const execute = await openModelPanel(pick);
  const selector = await screen.findByLabelText("Model package");
  expect(selector).toHaveValue("");
  execute.mockImplementation(async op => op === "model_list" ? { models: [qualified] } : {});
  fireEvent.click(screen.getByRole("button", { name: "Import model package…" }));
  await waitFor(() => expect(selector).toHaveValue(qualified.model_id));
  expect(pick).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Model input 1 source channel")).toHaveValue("1");
  expect(screen.getByLabelText("Model input 2 source channel")).toHaveValue("");
  expect(execute.mock.calls.some(([op]) => op === "model_preview")).toBe(false);
});

it("discards a late preview when the researcher changes the probability output", async () => {
  const execute = await openModelPanel();
  const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await screen.findByLabelText("Model package");
  choose("Model package", model.model_id);
  choose("Model input 2 source channel", "0");
  choose("Model scale mode", "override");
  choose("Override declaration", "Synthetic calibration test");
  const preview = screen.getByRole("button", { name: "Preview model overlay" });
  const save = screen.getByRole("button", { name: "Save preview as result" });
  const request = execute.getMockImplementation()!;
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => { finish = resolve; });
  execute.mockImplementation(async (op, args) => {
    if (op === "model_preview") await waiting;
    return request(op, args);
  });
  fireEvent.click(preview);
  expect(execute).toHaveBeenCalledWith("model_preview", expect.objectContaining({
    postprocessing: expect.objectContaining({ probability_channel: 0 }),
  }));
  choose("Probability channel", "1");
  await act(async () => { finish(); });
  expect(preview).toBeEnabled();
  expect(save).toBeDisabled();
  expect(screen.queryByText("Preview ready to save as a result.")).toBeNull();
  fireEvent.click(preview);
  await screen.findByText("Preview ready to save as a result.");
  expect(execute).toHaveBeenCalledWith("model_preview", expect.objectContaining({
    postprocessing: expect.objectContaining({ probability_channel: 1 }),
  }));
  expect(save).toBeEnabled();
});

it("requires explicit correction and sends the chosen channel indices and scale to preview only", async () => {
  const execute = await openModelPanel();
  const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await screen.findByLabelText("Model package");
  choose("Model package", model.model_id);
  fireEvent.click(screen.getByText("Technical record"));
  expect(screen.getByText("raw, 1 × 2 × 64 × 32 BCYX")).toBeVisible();
  expect(screen.getByLabelText("Model input 1 source channel")).toHaveValue("1");
  expect(screen.getByLabelText("Model input 2 source channel")).toHaveValue("");
  expect(screen.getByLabelText("Probability channel")).toHaveDisplayValue("inside (index 0)");
  const preview = screen.getByRole("button", { name: "Preview model overlay" });
  expect(preview).toBeDisabled();
  choose("Model scale mode", "override");
  expect(screen.getByLabelText("Override declaration")).toHaveValue("");
  choose("Override declaration", "Synthetic calibration test");
  expect(preview).toBeDisabled();
  choose("Model input 2 source channel", "0");
  choose("Probability channel", "1");
  expect(preview).toBeEnabled();
  choose("Model scale mode", "source");
  expect(preview).toBeDisabled();
  choose("Model scale mode", "override");
  expect(preview).toBeDisabled();
  choose("Override declaration", "Synthetic calibration test");
  choose("Override X scale", "0.25");
  expect(preview).toBeDisabled();
  choose("Override X scale", "0.5");
  const first = screen.getByRole("checkbox", { name: "1: A" });
  const second = screen.getByRole("checkbox", { name: "2: B" });
  expect(first).toBeChecked();
  expect(first).toBeDisabled();
  expect(second).not.toBeChecked();
  fireEvent.click(second);
  expect(first).toBeEnabled();
  fireEvent.click(first);
  expect(second).toBeDisabled();
  fireEvent.click(first);
  expect(screen.getByText("Preview overlay on 1: A.")).toBeVisible();
  expect(preview).toBeEnabled();
  expect(execute.mock.calls.some(([op]) => op === "model_preview")).toBe(false);
  fireEvent.click(preview);
  await screen.findByText("Preview ready to save as a result.");
  expect(execute).toHaveBeenCalledWith("model_preview", expect.objectContaining({
    channel_mapping: [
      { model_input_index: 0, model_channel: "first", source_channel: 1 },
      { model_input_index: 1, model_channel: "second", source_channel: 0 },
    ],
    scale: { mode: "override", scale_yx: [1, 0.5], scale_unit: "um", declaration: "Synthetic calibration test" },
    postprocessing: expect.objectContaining({ probability_channel: 1 }),
    measurement_channels: [0, 1], display: expect.objectContaining({ source_channel: 0 }),
  }));
  expect(execute.mock.calls.some(([op]) => op === "model_run")).toBe(false);
});
