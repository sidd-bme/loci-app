// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchSource } from "../shared/research-contracts";
import {
  assertInstanSegRequest,
  checkedInstanSegPair,
  checkedInstanSegStatus,
  INSTANSEG_ARCHIVE,
  INSTANSEG_ARCHIVE_BYTES,
  INSTANSEG_ARCHIVE_SHA256,
  INSTANSEG_ARTIFACT_ID,
  INSTANSEG_MODEL_ID,
  INSTANSEG_MODEL_VERSION,
  INSTANSEG_WEIGHTS_SHA256,
  instanSegTarget,
  type InstanSegPair,
  type InstanSegRequest,
} from "../shared/instanseg";
import { InstanSegPanel, type InstanSegPanelProps } from "./InstanSegPanel";

afterEach(cleanup);

const dimensions = { t: 2, c: 3, z: 3, y: 2048, x: 2048 };
const source: ResearchSource = {
  id: "a".repeat(32),
  sha256: "b".repeat(64),
  name: "Fluorescence crop",
  source_kind: "native",
  metadata: {
    selected_series: 2,
    dimensions,
    levels: [{ index: 0, dimensions }],
    axes: "TCZYX",
    sample_semantics: "none",
    channel_dtypes: ["uint8", "uint8", "uint8"],
  },
};

const selection = { t: 1, c: 1, z: 2, level: 0, x: 30, y: 20, width: 256, height: 128 } as const;
const request: InstanSegRequest = {
  source_id: source.id,
  source_sha256: source.sha256,
  series: 2,
  selection,
  input_channels: [1, 2, 0],
};
const wireStatus = {
  model_id: INSTANSEG_MODEL_ID,
  artifact_id: INSTANSEG_ARTIFACT_ID,
  model_version: INSTANSEG_MODEL_VERSION,
  archive_name: INSTANSEG_ARCHIVE,
  archive_bytes: INSTANSEG_ARCHIVE_BYTES,
  archive_sha256: INSTANSEG_ARCHIVE_SHA256,
  weights_sha256: INSTANSEG_WEIGHTS_SHA256,
  runtime_ready: true,
  model_present: true,
  model_ready: true,
  ready: true,
};
const installed = checkedInstanSegStatus(wireStatus);

function pairFor(request: InstanSegRequest): InstanSegPair {
  const bindings = { nuclei: "c".repeat(32), cells: "d".repeat(32) };
  const result = (layer: "nuclei" | "cells"): InstanSegPair["nuclei"] => ({
    schema: "loci.research-result/v1" as const,
    id: bindings[layer],
    series: request.series, measurement_channels: [...request.input_channels],
    source_id: request.source_id,
    source_sha256: request.source_sha256,
    kind: `instanseg-${layer}-2d`,
    created_at: "2026-12-06T00:00:00Z",
    revision_hash: (layer === "nuclei" ? "e" : "f").repeat(64),
    object_count: layer === "nuclei" ? 25 : 30,
    selection: request.selection,
    arrays: { labels: {
      shape: [request.selection.height, request.selection.width],
      dtype: "uint32",
      sha256: (layer === "nuclei" ? "1" : "2").repeat(64),
    } },
    instanseg: {
      model_id: INSTANSEG_MODEL_ID,
      archive_sha256: INSTANSEG_ARCHIVE_SHA256,
      weights_sha256: INSTANSEG_WEIGHTS_SHA256,
      parameters: {
        device: "cpu" as const,
        acquisition_pixel_size_um: null,
        channel_percentile_windows: request.input_channels.map((): [number, number] => [2, 10]),
        resampled_for_inference: false,
        working_shape_yx: [request.selection.height, request.selection.width] as [number, number],
      },
    },
    instanseg_layer: layer,
    instanseg_pair: bindings,
  });
  return { nuclei: result("nuclei"), cells: result("cells") };
}

function callbacks() {
  return {
    getStatus: vi.fn<InstanSegPanelProps["getStatus"]>().mockResolvedValue(installed),
    setup: vi.fn<InstanSegPanelProps["setup"]>().mockResolvedValue(installed),
    cancelDownload: vi.fn<InstanSegPanelProps["cancelDownload"]>().mockResolvedValue(undefined),
    onRun: vi.fn<InstanSegPanelProps["onRun"]>().mockImplementation(async (req) => pairFor(req)),
    onCancel: vi.fn<InstanSegPanelProps["onCancel"]>().mockResolvedValue(undefined),
    onOpen: vi.fn<InstanSegPanelProps["onOpen"]>().mockResolvedValue(undefined),
  };
}

it("validates the ordered, bounded scalar inputs on the selected native region", () => {
  expect(instanSegTarget(source, selection, [1, 2, 0])).toEqual(request);
  for (const inputs of [[], [0, 1], [1, 2, 2], [1, 3], [1, 1.5]]) {
    expect(instanSegTarget(source, selection, inputs)).toMatch(/distinct channels/);
  }
  expect(instanSegTarget(source, { ...selection, width: 1025 }, [1])).toMatch(/1,024 pixels/);
  expect(instanSegTarget(source, { ...selection, z_stop: 2 }, [1])).toMatch(/one Z slice/);
  expect(instanSegTarget(source, { ...selection, level: 1 }, [1])).toMatch(/level-0/);
  expect(instanSegTarget({ ...source, locator_state: "relink-required" }, selection, [1])).toMatch(/linked native image/);
  expect(instanSegTarget({ ...source, metadata: { ...source.metadata, axes: "YXS" } }, selection, [1])).toMatch(/scalar/);
  expect(instanSegTarget({
    ...source, metadata: { ...source.metadata, channel_dtypes: ["uint16", "uint8", "uint16"] },
  }, selection, [1, 2])).toMatch(/same type/);
});

it("checks the desktop bridge request before handing it to the engine", () => {
  expect(() => assertInstanSegRequest(request)).not.toThrow();
  const sparseChannels = [selection.c, 2, 0];
  delete sparseChannels[1];
  for (const invalid of [
    null,
    { ...request, path: "/unapproved/input" },
    { ...request, source_id: "arbitrary" },
    { ...request, source_sha256: "arbitrary" },
    { ...request, series: -1 },
    { ...request, input_channels: sparseChannels },
    { ...request, input_channels: [0, 1] },
    { ...request, input_channels: [1, 1] },
    { ...request, input_channels: [1, -1] },
    { ...request, selection: { ...selection, z_stop: 3 } },
    { ...request, selection: { ...selection, level: 1 } },
    { ...request, selection: { ...selection, width: 16 } },
    { ...request, selection: { ...selection, x: Number.MAX_SAFE_INTEGER } },
    {
      ...request,
      input_channels: [1, 0, 2, 3, 4, 5, 6, 7, 8],
      selection: { ...selection, width: 1024, height: 1024 },
    },
  ]) {
    expect(() => assertInstanSegRequest(invalid)).toThrow(/bounded native InstanSeg region/);
  }
});

it("rejects mismatched status and invalid, incomplete or cross-linked result pairs", () => {
  expect(installed).toEqual({ runtime_ready: true, model_present: true, model_ready: true, ready: true });
  expect(() => checkedInstanSegStatus({ ...wireStatus, ready: false })).toThrow(/setup status/);
  expect(() => checkedInstanSegStatus({ ...wireStatus, archive_sha256: "other" })).toThrow(/setup status/);
  const { nuclei, cells } = pairFor(request);
  expect(checkedInstanSegPair({ result: nuclei, results: [nuclei, cells] }, request)).toEqual({ nuclei, cells });
  const cancelled = { operation: "instanseg_segment", state: "cancelled", cancel_requested: true, result_ids: [] };
  expect(checkedInstanSegPair({ job: cancelled }, request)).toBeNull();
  expect(() => checkedInstanSegPair({ job: { ...cancelled, result_ids: [nuclei.id] } }, request)).toThrow();
  expect(() => checkedInstanSegPair({ job: cancelled, result: nuclei }, request)).toThrow();
  expect(() => checkedInstanSegPair({ job: cancelled, result: nuclei, results: [nuclei, cells] }, request)).toThrow();
  for (const results of [
    [nuclei],
    [cells, nuclei],
    [nuclei, { ...cells, measurement_channels: [...cells.measurement_channels].reverse() }],
    [nuclei, { ...cells, series: request.series + 1 }],
    [nuclei, { ...cells, instanseg_pair: { nuclei: cells.id, cells: cells.id } }],
    [nuclei, { ...cells, selection: { ...selection, t: 0 } }],
    [nuclei, { ...cells, instanseg: { ...cells.instanseg, parameters: null } }],
    [nuclei, { ...cells, arrays: { labels: { ...cells.arrays?.labels, dtype: "float32" } } }],
  ]) {
    expect(() => checkedInstanSegPair({ result: nuclei, results }, request)).toThrow(/saved InstanSeg pair/);
  }
});

it("opts in to additional channels in order and opens the exact saved layers", async () => {
  const props = callbacks();
  const { rerender } = render(<InstanSegPanel {...props} source={source} selection={selection} busy={false} />);
  expect(await screen.findByText("CPU runtime ready. InstanSeg model verified.")).toBeVisible();
  expect(screen.getByText(/Acquisition pixel size is unknown/)).toBeVisible();
  expect(screen.getByText(/displayed channel \(Channel 2\)/)).toBeVisible();
  const other = screen.getByRole("checkbox", { name: "Channel 3" });
  expect(other).not.toBeChecked();
  fireEvent.click(other);
  fireEvent.click(screen.getByRole("checkbox", { name: "Channel 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Run and save both label layers" }));
  const saved = within(await screen.findByRole("region", { name: "Saved InstanSeg pair" }));
  expect(props.onRun).toHaveBeenCalledWith(request, expect.stringMatching(/^instanseg-run:/));
  expect(saved.getByText("Saved 25 nuclear and 30 whole-cell instances.")).toBeVisible();
  fireEvent.click(saved.getByRole("button", { name: "Open whole-cell labels" }));
  await waitFor(() => expect(props.onOpen).toHaveBeenCalledWith(pairFor(request).cells));
  await waitFor(() => expect(saved.getByRole("button", { name: "Open nuclear labels" })).toBeEnabled());
  fireEvent.click(saved.getByRole("button", { name: "Open nuclear labels" }));
  await waitFor(() => expect(props.onOpen).toHaveBeenCalledWith(pairFor(request).nuclei));
  rerender(<InstanSegPanel {...props} source={source} selection={{ ...selection, t: 0 }} busy={false} />);
  expect(screen.queryByRole("region", { name: "Saved InstanSeg pair" })).toBeNull();
});

it("allows explicit ZIP setup and cancels only the active run", async () => {
  const props = callbacks();
  props.getStatus.mockResolvedValue({ ...installed, model_present: false, model_ready: false, ready: false });
  let finish: (result: InstanSegPair | null) => void = () => undefined;
  props.onRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  render(<InstanSegPanel {...props} source={source} selection={selection} busy={false} />);
  const run = screen.getByRole("button", { name: "Run and save both label layers" });
  expect(run).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: "Choose model ZIP…" }));
  await waitFor(() => expect(run).toBeEnabled());
  expect(props.setup).toHaveBeenCalledWith("weights");
  fireEvent.click(run);
  fireEvent.click(screen.getByRole("button", { name: "Cancel segmentation" }));
  expect(props.onCancel).toHaveBeenCalledWith(props.onRun.mock.calls[0][1]);
  expect(props.cancelDownload).not.toHaveBeenCalled();
  finish(null);
  expect(await screen.findByText("Segmentation cancelled.")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Saved InstanSeg pair" })).toBeNull();
});
