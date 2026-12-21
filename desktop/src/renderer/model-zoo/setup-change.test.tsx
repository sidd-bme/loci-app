// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelLibrarySelectionId } from "../../shared/model-library";
import type { ResearchDesktopApi, ResearchSource } from "../../shared/research-contracts";
import { ResearchCellposePanel } from "../ResearchCellposePanel";
import { StarDist2DPanel } from "../StarDist2DPanel";
import { notifyZooSetupChanged, useZooSetupChange } from "./setup-change";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("coalesces deferred setup notifications and drops them on variant switch or unmount", () => {
  const refresh = vi.fn();
  const { rerender, unmount } = renderHook(
    ({ id, busy }: { id: ModelLibrarySelectionId; busy: boolean }) => useZooSetupChange(id, busy, refresh),
    { initialProps: { id: "micro-sam-vit-b-lm" as ModelLibrarySelectionId, busy: true } },
  );
  notifyZooSetupChanged("micro-sam-vit-b-lm");
  notifyZooSetupChanged("micro-sam-vit-b-lm");
  expect(refresh).not.toHaveBeenCalled();
  rerender({ id: "micro-sam-vit-b-lm", busy: false });
  expect(refresh).toHaveBeenCalledOnce();
  rerender({ id: "micro-sam-vit-b-lm", busy: true });
  notifyZooSetupChanged("micro-sam-vit-b-lm");
  rerender({ id: "micro-sam-vit-t-lm", busy: false });
  notifyZooSetupChanged("micro-sam-vit-b-lm");
  unmount();
  notifyZooSetupChanged("micro-sam-vit-t-lm");
  expect(refresh).toHaveBeenCalledOnce();
});

const source: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), name: "Test.tif", source_kind: "native",
  metadata: {
    selected_series: 0, axes: "TCZYX", sample_semantics: "none",
    dimensions: { t: 1, c: 2, z: 1, y: 128, x: 128, s: 1 },
    channel_names: ["A", "B"], channel_dtypes: ["uint16", "uint16"],
  },
};
const selection = { x: 0, y: 0, width: 128, height: 128, level: 0, t: 0, c: 0, z: 0 };

it("rechecks the mounted StarDist model after shared runtime setup without losing the threshold", async () => {
  const initial = { platform_supported: true, runtime_ready: true, runtime_shared: true, model_ready: false, ready: false };
  const stardist2dStatus = vi.fn().mockResolvedValueOnce(initial).mockResolvedValue({ ...initial, model_ready: true, ready: true });
  const onRun = vi.fn(), onPreview = vi.fn();
  render(<StarDist2DPanel api={{ stardist2dStatus } as unknown as ResearchDesktopApi}
    source={source} selection={selection} busy={false} selected={null} onChannel={vi.fn()} onPlane={vi.fn()}
    onPreview={onPreview} onRun={onRun} onInspect={vi.fn()} onEdit={vi.fn()} />);
  await screen.findByText("Shared StarDist CPU environment registered");
  const threshold = screen.getByLabelText("Probability threshold");
  fireEvent.change(threshold, { target: { value: "0.61" } });
  const run = screen.getByRole("button", { name: "Run and save nuclear labels" });
  expect(run).toBeDisabled();
  act(() => notifyZooSetupChanged("plantseg-ovules-ds1x"));
  expect(stardist2dStatus).toHaveBeenCalledOnce();
  for (const id of ["care-planaria-3d", "stardist-tapenade-3d", "stardist-2d-paper-dsb2018"] as const) {
    await act(async () => notifyZooSetupChanged(id));
  }
  expect(stardist2dStatus).toHaveBeenCalledTimes(4);
  expect(run).toBeEnabled();
  expect(screen.getByLabelText("Probability threshold")).toBe(threshold);
  expect(threshold).toHaveValue(0.61);
  expect(onRun).not.toHaveBeenCalled();
  expect(onPreview).not.toHaveBeenCalled();
});

it("updates only the Cellpose checkpoint and preserves an invalid draft and measurement selection", async () => {
  const id = "cellpose-sam-v2";
  const model = { artifactId: "cpsam_v2", expectedSizeBytes: 1024 };
  const listProfiles = vi.fn().mockResolvedValue([{
    id, model, name: "Test", rights: {}, validation: {}, recommendedSettings: { diameter_px: 32 },
    settingsContract: [{ key: "diameter_px", label: "Diameter", valueType: "number", minimum: 1, maximum: 1000 }],
  }]);
  const getCellposeStatus = vi.fn()
    .mockResolvedValueOnce({ profileId: id, ready: false, model: { ...model, verified: false } })
    .mockResolvedValue({ profileId: id, ready: true, model: { ...model, verified: true } });
  vi.stubGlobal("loci", { getCellposeStatus, listProfiles });
  const execute = vi.fn().mockResolvedValue({});
  render(<ResearchCellposePanel api={{ execute } as unknown as ResearchDesktopApi} source={source}
    selection={selection} profileId={id} busy={false} onBusy={vi.fn()} onError={vi.fn()} onResult={vi.fn()} />);
  const diameter = await screen.findByLabelText("Diameter");
  fireEvent.change(diameter, { target: { value: "bad" } });
  fireEvent.change(screen.getByLabelText("Cellpose measurement channel"), { target: { value: "1" } });
  act(() => notifyZooSetupChanged("cellpose-sam"));
  expect(getCellposeStatus).toHaveBeenCalledOnce();
  await act(async () => notifyZooSetupChanged(id));
  expect(screen.getByText("Ready locally")).toBeVisible();
  expect(listProfiles).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Diameter")).toHaveValue("bad");
  expect(screen.getByLabelText("Cellpose measurement channel")).toHaveValue("1");
  expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
  expect(execute.mock.calls.some(([op]) => op !== "cellpose_preflight")).toBe(false);
});
