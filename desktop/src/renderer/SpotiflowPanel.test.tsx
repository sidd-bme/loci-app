// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { checkedSpotPlane, compatibleSpotMask, spotPlane, type SpotiflowPreview, type SpotiflowStatus, type SpotPage, type SpotTable } from "../shared/spotiflow";
import { SpotiflowPanel } from "./SpotiflowPanel";
import { spotiflowIdentity, SPOTIFLOW_MODELS } from "../shared/spotiflow";
import { notifyZooSetupChanged } from "./model-zoo/setup-change";

afterEach(cleanup);
const binding = { source_id: "a".repeat(32), source_sha256: "b".repeat(64), series: 1, t: 0, c: 1, z: 2, width: 40, height: 30 };
const source: ResearchSource = { id: binding.source_id, sha256: binding.source_sha256, name: "test.tif", source_kind: "native",
  metadata: { dimensions: { x: 40, y: 30, c: 2, t: 1, z: 3, s: 1 }, selected_series: 1, sample_semantics: "none" } };
const selection: ResearchSelection = { x: 0, y: 0, t: 0, c: 1, z: 2, width: 40, height: 30, level: 0 };
const table: SpotTable = { ...binding, id: "c".repeat(32), document_sha256: "c".repeat(64), file_sha256: "d".repeat(64),
  point_count: 26, software_version: "0.6.5", model: "fluo_live" };
const rows = Array.from({ length: 26 }, (_, i) => ({ point_id: i + 1, x: i+.25, y: .5, x_text: String(i+.25), y_text: "0.500",
  pixel_x: i, pixel_y: 1, raw_value: 0, detector_probability: null, upstream_intensity: 9.75 }));
const mask: ResearchResult = { id: "e".repeat(32), revision_hash: "f".repeat(64), selection: { ...selection, c: 0 }, kind: "segmentation", created_at: "now",
  schema: "loci.research-result/v1", source_id: source.id, source_sha256: source.sha256, arrays: { labels: { shape: [30,40] } }, object_count: 2, review: { disposition: "reviewed" } };
const batch = { table, total: rows.length, offset: 0, rows };
const returnedCounts = { table, result_id: mask.id, revision_hash: mask.revision_hash, review_revision: 1, review_sha256: "0".repeat(64),
  point_channel: 1, label_channel: 0, offset: 0, total: 2, point_count: 26, background_count: 24, rows: [{ object_id: 7, spot_count: 2 }, { object_id: 199, spot_count: 0 }] };
function setup(overrides: Partial<ResearchDesktopApi> = {}, native?: ComponentProps<typeof SpotiflowPanel>["native"]) {
  const api = { listSpotiflow: vi.fn().mockResolvedValue({ tables: [table] }), spotiflowPoints: vi.fn().mockResolvedValue(batch),
    spotiflowCounts: vi.fn().mockResolvedValue(returnedCounts), importSpotiflow: vi.fn().mockResolvedValue(table), ...overrides } as unknown as ResearchDesktopApi;
  const props = { api, binding, name: source.name, results: [mask], busy: false, onOverlay: vi.fn(), onLocate: vi.fn(), onPreviewOverlay: vi.fn(), native };
  return { props, ...render(<SpotiflowPanel {...props} />) };
}

it("binds the full native series, channel and plane, excluding crops, projections and other mask revisions", () => {
  expect(spotPlane(source, selection, "plane")).toEqual(binding);
  for (const change of [{ level: 1 }, { x: 1 }, { z_stop: 3 }, { c: 2 }]) expect(typeof spotPlane(source, { ...selection, ...change }, "plane")).toBe("string");
  expect(typeof spotPlane(source, selection, "max")).toBe("string");
  expect(typeof spotPlane({ ...source, source_kind: "whole_slide" }, selection, "plane")).toBe("string");
  expect(compatibleSpotMask(binding, mask)).toBe(true);
  for (const change of [{ kind: "registered-derived" }, { channel_mapping: [{ model_input_index: 0, model_channel: "input", source_channel: 0 }] }, { schema: "loci.research-result/v2" as const }, { source_sha256: "0".repeat(64) }, { selection: { ...selection, t: 1 } },
    { review: { disposition: "pending" } }, { review: { disposition: "reviewed", revision_hash: "1".repeat(64) } }, { arrays: {} }])
    expect(compatibleSpotMask(binding, { ...mask, ...change })).toBeFalsy();
  expect(() => checkedSpotPlane({ ...binding, path: "/a.csv" })).toThrow();
  expect(() => checkedSpotPlane({ ...binding, width: "40" })).toThrow();
});

it("pages rows without changing the overlay, locates fractional centres and retains measured zero and missing score", async () => {
  const { props } = setup();
  await screen.findByRole("button", { name: "Select point 25" });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.click(screen.getByRole("button", { name: "Select point 26" }));
  const row = within(screen.getByRole("region", { name: "Point 26 measurements" }));
  expect(row.getByText(/Detector probability unreported, Upstream intensity 9.75/)).toBeVisible();
  expect(row.getByText("Raw source value 0 at Y 1, X 25")).toBeVisible();
  fireEvent.click(row.getByRole("button", { name: "Locate point" }));
  expect(props.onLocate).toHaveBeenCalledWith(rows[25]);
  expect(props.onOverlay).toHaveBeenLastCalledWith({ table, rows, selected: 26 });
  fireEvent.change(screen.getByLabelText("Reviewed mask"), { target: { value: mask.id } });
  expect(await screen.findByText("Background: 24, Assigned: 2")).toBeVisible();
  expect(screen.getByText("Detection C 2, Mask C 1")).toBeVisible();
  expect(screen.getByRole("table", { name: "Points per reviewed object" }).lastElementChild?.lastElementChild).toHaveTextContent("1990");
  expect(props.api.spotiflowCounts).toHaveBeenCalledWith(binding, table.id, mask.id, mask.revision_hash, 0, 25);
});

it("imports the selected plane in one action and requires a valid producer and human control", async () => {
  const { props, rerender } = setup({ listSpotiflow: async () => ({ tables: [] }) });
  const button = screen.getByRole("button", { name: "Import Spotiflow CSV…" });
  const model = screen.getByLabelText("Spotiflow model");
  expect(button).toHaveAccessibleDescription(/native pixel coordinates refer to the full source plane/);
  fireEvent.change(model, { target: { value: "" } });
  expect(button).toBeDisabled();
  fireEvent.change(model, { target: { value: "fluo_live" } });
  rerender(<SpotiflowPanel {...props} busy />);
  expect(button).toBeDisabled();
  rerender(<SpotiflowPanel {...props} />);
  expect(button).toBeEnabled();
  expect(props.api.importSpotiflow).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByRole("button", { name: "Select point 1" });
  expect(props.api.importSpotiflow).toHaveBeenCalledExactlyOnceWith(binding, "fluo_live");
});

it("discards a delayed point read after changing to another plane", async () => {
  let resolve!: (p: SpotPage) => void;
  const { props, rerender } = setup({ spotiflowPoints: () => new Promise(r => { resolve = r; }) });
  await waitFor(() => expect(resolve).toBeTypeOf("function"));
  const next = { ...binding, c: 0 };
  rerender(<SpotiflowPanel key="new plane" {...props} binding={next} />);
  await act(async () => resolve(batch));
  expect(screen.queryByRole("table", { name: "Detected point coordinates" })).toBeNull();
  expect(props.onOverlay).not.toHaveBeenCalledWith(expect.objectContaining({ table }));
});

const ready = { platform_supported: true, runtime_ready: true, model_ready: true, ready: true };
const needsSetup = { platform_supported: true, runtime_ready: false, model_ready: false, ready: false };
const preview: SpotiflowPreview = { binding, preview_id: "a".repeat(32), preview_sha256: "e".repeat(64), point_count: rows.length,
  rows: rows.map(({ point_id, x, y }) => ({ point_id, x, y, intensity: 0, probability: .75 })) };
function nativeApi() {
  return {
    status: vi.fn<() => Promise<SpotiflowStatus>>().mockResolvedValue(ready),
    setup: vi.fn<(part: "runtime" | "weights") => Promise<SpotiflowStatus | null>>(),
    preview: vi.fn().mockResolvedValue(preview),
    save: vi.fn().mockResolvedValue({ ...table, preview_id: preview.preview_id, preview_sha256: preview.preview_sha256 }),
  };
}

function managedApi() {
  const runtimeReady = { ...needsSetup, runtime_ready: true };
  return { ...nativeApi(),
    status: vi.fn().mockResolvedValue(needsSetup),
    planInstall: vi.fn().mockResolvedValue({ download_bytes: 289_000_000, required_free_bytes: 600_000_000, available_bytes: 800_000_000, platform_supported: true }),
    installRuntime: vi.fn().mockResolvedValue(runtimeReady),
    installModel: vi.fn().mockResolvedValue(ready),
    installProgress: vi.fn().mockResolvedValue({ state: "running", phase: "download", completed_bytes: 50_000_000, total_bytes: 289_000_000 }),
    cancelInstall: vi.fn().mockResolvedValue(true),
  };
}

it("keeps producer text and saved tables separate from the selected native checkpoint", async () => {
  const native = nativeApi();
  const { props } = setup({}, native);
  const select = screen.getByRole("combobox", { name: "Spotiflow checkpoint" });
  expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual(["Live cells", "General", "HybISS", "Synthetic"]);
  await screen.findByRole("button", { name: "Select point 1" });
  fireEvent.change(screen.getByLabelText("Spotiflow model"), { target: { value: "producer-model" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview detections" }));
  await screen.findByRole("button", { name: "Discard preview" });
  const model = "spotiflow-hybiss";
  const identity = spotiflowIdentity(model);
  native.status.mockResolvedValue({ ...needsSetup, ...identity });
  fireEvent.change(select, { target: { value: model } });
  await screen.findByText("hybiss.zip");
  expect(native.status.mock.calls).toEqual([[], [model]]);
  expect(props.onPreviewOverlay).toHaveBeenLastCalledWith(null);
  expect(props.onOverlay).toHaveBeenLastCalledWith(null);
  expect(screen.queryByRole("button", { name: "Save detections to study" })).toBeNull();
  expect(screen.getByLabelText("Spotiflow model")).toHaveValue("producer-model");
  expect(props.api.listSpotiflow).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByLabelText("Point table"), { target: { value: table.id } });
  await screen.findByRole("button", { name: "Select point 1" });
  native.setup.mockResolvedValueOnce({ ...needsSetup, runtime_ready: true, ...identity })
    .mockResolvedValueOnce({ ...ready, ...identity });
  fireEvent.click(screen.getByRole("button", { name: "Choose CPU runtime…" }));
  await screen.findByText("CPU runtime registered");
  fireEvent.click(screen.getByRole("button", { name: "Choose model archive…" }));
  await screen.findByRole("button", { name: "Preview detections" });
  expect(native.setup.mock.calls).toEqual([["runtime", model], ["weights", model]]);
  expect(native.preview).toHaveBeenCalledOnce();
  expect(native.save).not.toHaveBeenCalled();
});

it("rechecks the alternate archive after the shared runtime installs and binds preview and save to it", async () => {
  const native = managedApi();
  const model = "spotiflow-general";
  const identity = spotiflowIdentity(model);
  const receipt = { model_id: model };
  native.status.mockResolvedValueOnce(ready).mockResolvedValueOnce({ ...needsSetup, ...identity })
    .mockResolvedValue({ ...needsSetup, runtime_ready: true, ...identity });
  native.installRuntime.mockResolvedValue(ready); // The original detector's archive already exists.
  native.installModel.mockResolvedValue({ ...ready, ...identity });
  native.preview.mockResolvedValue({ ...preview, native_receipt: receipt });
  native.save.mockResolvedValue({ ...table, model: identity.model_version, native_receipt: receipt,
    preview_id: preview.preview_id, preview_sha256: preview.preview_sha256 });
  setup({ listSpotiflow: async () => ({ tables: [] }) }, native);
  await screen.findByRole("button", { name: "Preview detections" });
  fireEvent.change(screen.getByLabelText("Spotiflow checkpoint"), { target: { value: model } });
  const install = await screen.findByRole("button", { name: "Download and install" });
  expect(native.installModel).not.toHaveBeenCalled();
  expect(native.installRuntime).not.toHaveBeenCalled();
  fireEvent.click(install);
  const detect = await screen.findByRole("button", { name: "Preview detections" });
  expect(native.status.mock.calls).toEqual([[], [model], [model]]);
  expect(native.installRuntime).toHaveBeenCalledExactlyOnceWith();
  expect(native.installModel).toHaveBeenCalledExactlyOnceWith(model);
  expect(native.preview).not.toHaveBeenCalled();
  fireEvent.click(detect);
  fireEvent.click(await screen.findByRole("button", { name: "Save detections to study" }));
  await screen.findByText(/general 0.6.0 best, CSV/);
  expect(native.preview).toHaveBeenCalledExactlyOnceWith(binding, model);
  expect(native.save).toHaveBeenCalledExactlyOnceWith(binding, preview.preview_id, preview.preview_sha256, model);
});

it("refreshes a shared Spotiflow setup and refuses a mismatched archive or preview receipt", async () => {
  const native = nativeApi();
  const model = "spotiflow-synth-complex";
  const identity = spotiflowIdentity(model);
  native.status.mockResolvedValueOnce(ready).mockResolvedValueOnce({
    ...ready, ...identity, archive_sha256: SPOTIFLOW_MODELS["spotiflow-general"].sha256,
  }).mockResolvedValue({ ...ready, ...identity });
  const { props } = setup({}, native);
  await screen.findByRole("button", { name: "Preview detections" });
  fireEvent.change(screen.getByLabelText("Spotiflow checkpoint"), { target: { value: model } });
  expect(await screen.findByRole("alert")).toHaveTextContent("Invalid Spotiflow setup status");
  expect(screen.queryByRole("button", { name: "Preview detections" })).toBeNull();
  act(() => notifyZooSetupChanged("spotiflow-general"));
  native.preview.mockResolvedValue({ ...preview, native_receipt: { model_id: "spotiflow-general" } });
  const detect = await screen.findByRole("button", { name: "Preview detections" });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(detect);
  await screen.findByText("The preview does not match the selected checkpoint.");
  expect(native.status).toHaveBeenLastCalledWith(model);
  expect(screen.queryByRole("button", { name: "Save detections to study" })).toBeNull();
  expect(props.onPreviewOverlay).toHaveBeenLastCalledWith(null);
});

it("keeps the reviewed draft if the save reply describes a different detector", async () => {
  const native = nativeApi();
  const model = "spotiflow-general";
  const draft = { ...preview, native_receipt: { model_id: model } };
  native.status.mockResolvedValueOnce(ready).mockResolvedValue({ ...ready, ...spotiflowIdentity(model) });
  native.preview.mockResolvedValue(draft);
  native.save.mockResolvedValue({ ...table, preview_id: draft.preview_id, preview_sha256: draft.preview_sha256,
    native_receipt: { model_id: "spotiflow-hybiss" } });
  const { props } = setup({ listSpotiflow: async () => ({ tables: [] }) }, native);
  await screen.findByRole("button", { name: "Preview detections" });
  fireEvent.change(screen.getByLabelText("Spotiflow checkpoint"), { target: { value: model } });
  fireEvent.click(await screen.findByRole("button", { name: "Preview detections" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save detections to study" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("does not match the detection preview");
  expect(props.onPreviewOverlay).toHaveBeenLastCalledWith(draft);
  expect(props.api.spotiflowPoints).not.toHaveBeenCalled();
});

it("discards a delayed preview even if the gallery returns to the original checkpoint", async () => {
  const native = nativeApi();
  let finish!: (value: SpotiflowPreview) => void;
  native.preview.mockReturnValueOnce(new Promise<SpotiflowPreview>(resolve => { finish = resolve; }));
  const { props, rerender } = setup({}, native);
  fireEvent.click(await screen.findByRole("button", { name: "Preview detections" }));
  native.status.mockResolvedValueOnce({ ...ready, ...spotiflowIdentity("spotiflow-general") });
  rerender(<SpotiflowPanel {...props} modelId="spotiflow-general" />);
  rerender(<SpotiflowPanel {...props} modelId="spotiflow-fluo-live" />);
  await act(async () => finish(preview));
  expect(props.onPreviewOverlay).not.toHaveBeenCalledWith(preview);
  expect(screen.queryByRole("button", { name: "Save detections to study" })).toBeNull();
  expect(native.save).not.toHaveBeenCalled();
});

it("reviews the managed download before installing the runtime and released model", async () => {
  const native = managedApi();
  setup({}, native);
  await waitFor(() => expect(native.planInstall).toHaveBeenCalledOnce());
  expect(native.installRuntime).not.toHaveBeenCalled();
  expect(native.installModel).not.toHaveBeenCalled();
  expect(screen.getByText("Use local files")).toBeVisible();
  expect(await screen.findByText(/download.*CPU.*BSD-3-Clause/)).toHaveTextContent(`${(376.9).toLocaleString()} MB download`);
  expect(screen.getByText("CPU runtime needs 600 MB free. 800 MB available.")).toBeVisible();
  expect(native.installRuntime).not.toHaveBeenCalled();
  expect(native.installModel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Download and install" }));
  expect(await screen.findByRole("button", { name: "Preview detections" })).toBeEnabled();
  expect(native.installRuntime).toHaveBeenCalledTimes(1);
  expect(native.installRuntime).toHaveBeenCalledBefore(native.installModel);
  expect(native.installModel).toHaveBeenCalledTimes(1);
  expect(native.preview).not.toHaveBeenCalled();
});

it("blocks an install without enough runtime space and permits a fresh plan", async () => {
  const native = managedApi();
  native.planInstall.mockResolvedValueOnce({ download_bytes: 289_000_000, required_free_bytes: 600_000_000, available_bytes: 100_000_000, platform_supported: true });
  setup({}, native);
  const install = await screen.findByRole("button", { name: "Download and install" });
  expect(install).toBeDisabled();
  expect(screen.getByText("Free up space for the CPU runtime and check again.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByRole("button", { name: "Download and install" })).toBeEnabled();
  expect(native.planInstall).toHaveBeenCalledTimes(2);
  expect(native.installRuntime).not.toHaveBeenCalled();
});

it("shows installation progress and stops before starting the next download after cancellation", async () => {
  const native = managedApi();
  native.cancelInstall.mockResolvedValueOnce(false);
  let finish!: (state: SpotiflowStatus) => void;
  native.installRuntime.mockReturnValueOnce(new Promise<SpotiflowStatus>(resolve => { finish = resolve; }));
  setup({}, native);
  fireEvent.click(await screen.findByRole("button", { name: "Download and install" }));
  expect(await screen.findByText("50 MB of 289 MB")).toBeVisible();
  expect(screen.getByRole("progressbar", { name: "Spotiflow installation" })).toHaveAttribute("value", "50000000");
  fireEvent.click(screen.getByRole("button", { name: "Cancel installation" }));
  expect(await screen.findByText("Waiting for the current step to finish.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel installation" }));
  expect(native.cancelInstall).toHaveBeenCalledTimes(2);
  await act(async () => finish({ ...needsSetup, runtime_ready: true }));
  expect(screen.getByText("Installation stopped. You can resume setup at any time.")).toBeVisible();
  expect(native.installModel).not.toHaveBeenCalled();
  expect(await screen.findByText(/MB download/)).toHaveTextContent(`${(87.9).toLocaleString()} MB download`);
  expect(screen.queryByText(/CPU runtime needs/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Download and install" }));
  expect(await screen.findByRole("button", { name: "Preview detections" })).toBeEnabled();
  expect(native.installRuntime).toHaveBeenCalledTimes(1);
  expect(native.installModel).toHaveBeenCalledTimes(1);
});

it("does not start another transfer when an install response belongs to a previous plane", async () => {
  const native = managedApi();
  let finish!: (state: SpotiflowStatus) => void;
  native.installRuntime.mockReturnValueOnce(new Promise<SpotiflowStatus>(resolve => { finish = resolve; }));
  const { props, rerender } = setup({}, native);
  fireEvent.click(await screen.findByRole("button", { name: "Download and install" }));
  rerender(<SpotiflowPanel {...props} binding={{ ...binding, c: 0 }} api={{ ...props.api, listSpotiflow: async () => ({ tables: [] }) }} />);
  await act(async () => finish({ ...needsSetup, runtime_ready: true }));
  expect(native.installModel).not.toHaveBeenCalled();
  expect(await screen.findByRole("button", { name: "Download and install" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Preview detections" })).toBeNull();
});

it("reports a missing registration after setup and lets the user retry", async () => {
  const native = nativeApi();
  native.status.mockResolvedValue(needsSetup);
  native.setup.mockResolvedValueOnce(needsSetup).mockResolvedValueOnce({ ...needsSetup, runtime_ready: true });
  setup({}, native);
  const runtime = await screen.findByRole("button", { name: "Choose CPU runtime…" });
  fireEvent.click(runtime);
  expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t register the CPU runtime");
  expect(screen.queryByRole("button", { name: "Preview detections" })).toBeNull();
  fireEvent.click(runtime);
  await screen.findByText("CPU runtime registered");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("uses separate pickers and offers inference only when the runtime and archive are verified", async () => {
  const native = nativeApi();
  native.status.mockResolvedValue(needsSetup);
  native.setup.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...needsSetup, runtime_ready: true }).mockResolvedValueOnce(ready);
  setup({}, native);
  const runtime = await screen.findByRole("button", { name: "Choose CPU runtime…" });
  expect(screen.getByText("fluo_live.zip")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Preview detections" })).toBeNull();
  fireEvent.click(runtime);
  await waitFor(() => expect(runtime).toBeEnabled());
  fireEvent.click(runtime);
  await screen.findByText("CPU runtime registered");
  fireEvent.click(screen.getByRole("button", { name: "Choose model archive…" }));
  expect(await screen.findByRole("button", { name: "Preview detections" })).toBeEnabled();
  expect(native.setup.mock.calls).toEqual([["runtime"], ["runtime"], ["weights"]]);
  expect(native.preview).not.toHaveBeenCalled();
});

it("inspects the preview numerically and saves only the preview the user selected", async () => {
  const native = nativeApi();
  const { props } = setup({ listSpotiflow: async () => ({ tables: [] }) }, native);
  fireEvent.click(await screen.findByRole("button", { name: "Preview detections" }));
  expect(screen.getByText(/Track or cancel this run in Job Center/)).toBeVisible();
  const coordinates = await screen.findByRole("table", { name: "Spotiflow preview coordinates" });
  expect(within(coordinates).getByRole("columnheader", { name: "Interpolated intensity" })).toBeVisible();
  expect(within(coordinates).getByRole("columnheader", { name: "Detector probability" })).toBeVisible();
  const first = within(coordinates).getAllByRole("row")[1];
  expect(within(first).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["1", "0.5", "0.25", "0", "0.75"]);
  // The preview table can mount before the passive overlay callbacks run.
  await waitFor(() => {
    expect(props.onOverlay).toHaveBeenLastCalledWith(null);
    expect(props.onPreviewOverlay).toHaveBeenLastCalledWith(preview);
  });
  expect(native.preview).toHaveBeenCalledExactlyOnceWith(binding);
  expect(native.save).not.toHaveBeenCalled();
  const scroller = coordinates.parentElement!;
  scroller.scrollTop = 180;
  fireEvent.click(within(screen.getByRole("navigation", { name: "Spotiflow preview" })).getByRole("button", { name: "Next" }));
  expect(scroller.scrollTop).toBe(0);
  expect(within(coordinates).getByRole("cell", { name: "26" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save detections to study" }));
  await screen.findByRole("button", { name: "Select point 1" });
  expect(native.save).toHaveBeenCalledExactlyOnceWith(binding, preview.preview_id, preview.preview_sha256);
  expect(screen.queryByRole("table", { name: "Spotiflow preview coordinates" })).toBeNull();
  // The coordinates render before the passive effect publishes the saved overlay.
  await waitFor(() => expect(props.onOverlay).toHaveBeenLastCalledWith({ table, rows, selected: null }));
  expect(props.onPreviewOverlay).toHaveBeenLastCalledWith(null);
});

it("shows the draft overlay alone and restores the prior point table when discarded", async () => {
  const native = nativeApi();
  const { props } = setup({}, native);
  fireEvent.click(await screen.findByRole("button", { name: "Select point 4" }));
  fireEvent.click(await screen.findByRole("button", { name: "Preview detections" }));
  const discard = await screen.findByRole("button", { name: "Discard preview" });
  expect(screen.queryByRole("table", { name: "Detected point coordinates" })).toBeNull();
  await waitFor(() => {
    expect(props.onOverlay).toHaveBeenLastCalledWith(null);
    expect(props.onPreviewOverlay).toHaveBeenLastCalledWith(preview);
  });
  fireEvent.click(discard);
  expect(props.onPreviewOverlay).toHaveBeenLastCalledWith(null);
  expect(props.onOverlay).toHaveBeenLastCalledWith({ table, rows, selected: 4 });
  expect(screen.getByRole("table", { name: "Detected point coordinates" })).toBeVisible();
  expect(native.save).not.toHaveBeenCalled();
});

it("ignores late detections even after returning to the previous plane", async () => {
  const native = nativeApi();
  let finish!: (value: SpotiflowPreview) => void;
  native.preview.mockReturnValueOnce(new Promise<SpotiflowPreview>(resolve => { finish = resolve; }));
  const { props, rerender } = setup({ listSpotiflow: async () => ({ tables: [] }) }, native);
  fireEvent.click(await screen.findByRole("button", { name: "Preview detections" }));
  rerender(<SpotiflowPanel {...props} binding={{ ...binding, c: 0 }} />);
  rerender(<SpotiflowPanel {...props} />);
  await act(async () => finish(preview));
  expect(props.onPreviewOverlay).not.toHaveBeenCalledWith(preview);
  expect(screen.queryByRole("button", { name: "Save detections to study" })).toBeNull();
  expect(screen.queryByRole("table", { name: "Spotiflow preview coordinates" })).toBeNull();
  expect(screen.getByRole("button", { name: "Preview detections" })).toBeEnabled();
});

it("clears a completed preview on plane change and keeps CSV import available on an unsupported plane", async () => {
  const native = nativeApi();
  const { props, rerender } = setup({ listSpotiflow: async () => ({ tables: [] }) }, native);
  fireEvent.click(await screen.findByRole("button", { name: "Preview detections" }));
  await screen.findByRole("button", { name: "Save detections to study" });
  rerender(<SpotiflowPanel {...props} binding={{ ...binding, z: 0 }} native={{ ...native, unavailable: "Choose a supported fluorescence channel." }} />);
  expect(props.onPreviewOverlay).toHaveBeenLastCalledWith(null);
  expect(screen.getByText("Choose a supported fluorescence channel.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save detections to study" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Preview detections" })).toBeNull();
  expect(screen.getByRole("button", { name: "Import Spotiflow CSV…" })).toBeEnabled();
});

it("retains a zero-detection result after a cancelled preview and adopts it only on save", async () => {
  const native = nativeApi();
  native.preview.mockRejectedValueOnce(new Error("Spotiflow preview was cancelled.")).mockResolvedValueOnce({ ...preview, point_count: 0, rows: [] });
  const emptyTable = { ...table, point_count: 0 };
  native.save.mockResolvedValueOnce(emptyTable);
  setup({ listSpotiflow: async () => ({ tables: [] }), spotiflowPoints: async () => ({ table: emptyTable, total: 0, offset: 0, rows: [] }) }, native);
  const button = await screen.findByRole("button", { name: "Preview detections" });
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("Spotiflow preview was cancelled.");
  fireEvent.click(button);
  expect(await screen.findByRole("heading", { name: "0 detections in preview" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("table", { name: "Spotiflow preview coordinates" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save detections to study" }));
  expect(await screen.findByRole("heading", { name: "0 detected points" })).toBeVisible();
});
