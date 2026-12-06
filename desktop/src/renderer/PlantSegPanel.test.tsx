// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSource } from "../shared/research-contracts";
import { PLANTSEG_ID, PLANTSEG_WEIGHTS, assertPlantSegRequest, centralPlantSegCrop, checkedPlantSegResult, checkedPlantSegRun, checkedPlantSegStatus, plantSegTarget } from "../shared/plantseg";
import { PlantSegPanel } from "./PlantSegPanel";

afterEach(cleanup);
const source: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), name: "Ovule", source_kind: "native",
  metadata: { selected_series: 2, axes: "TCZYX", dimensions: { t: 2, c: 2, z: 128, y: 300, x: 480 },
    sample_semantics: "none", channel_dtypes: ["uint8", "uint16"],
    physical_calibration: { axes: "ZYX", spacing: [235, 150, 150], unit: "nm" } },
};
const selection = { level: 0, c: 1, t: 1, x: 192, y: 102, z: 40, width: 96, height: 96, z_stop: 88 };
const request = { source_id: source.id, source_sha256: source.sha256, series: 2, selection };
const result: ResearchResult = {
  id: "c".repeat(32), revision_hash: "d".repeat(64), created_at: "now", object_count: 38,
  source_id: source.id, source_sha256: source.sha256, selection, kind: "plantseg-cells-3d", schema: "loci.research-result/v1",
  arrays: { labels: { shape: [48, 96, 96], dtype: "uint32" } },
  plantseg: { model_id: PLANTSEG_ID, weights_sha256: PLANTSEG_WEIGHTS.sha256, series: 2,
    measurements_scope: "analysis-crop-only", crop_boundary_object_count: 11 },
};
it("only accepts a cancelled job if it published no result", () => {
  const job = {operation:"plantseg_segment",state:"cancelled",cancel_requested:true,result_ids:[]};
  expect(checkedPlantSegRun({job},request)).toBeNull();
  expect(() => checkedPlantSegRun({job,result},request)).toThrow("inconsistent");
  expect(() => checkedPlantSegRun({job:{...job,result_ids:[result.id]}},request)).toThrow("inconsistent");
  expect(() => checkedPlantSegRun({job:{...job,operation:"another_task"}},request)).toThrow("inconsistent");
});

const ready = { model_id: PLANTSEG_ID, runtime_ready: true, model_ready: true, platform_supported: true, ready: true } as const;
const initial = { ...ready, ready: false, runtime_ready: false, model_ready: false };
const api = () => ({
  plantsegStatus: vi.fn().mockResolvedValue(initial), setupPlantSeg: vi.fn(),
  plantsegInstallPlan: vi.fn().mockResolvedValue({ platform_supported: true, download_bytes: 171476687, required_free_bytes: 2**30, available_bytes: 2**31 }),
  installPlantSegRuntime: vi.fn().mockResolvedValue({ ...initial, runtime_ready: true }),
  installPlantSegModel: vi.fn().mockResolvedValue(ready), plantsegInstallProgress: vi.fn().mockResolvedValue(null),
  cancelPlantSegInstall: vi.fn(),
});
it("clips eight real voxels per side before applying the registered acquisition grid", () => {
  expect(centralPlantSegCrop(source, { ...selection, width: 480, height: 300, z_stop: 128 })).toEqual(selection);
  expect(plantSegTarget(source, selection)).toEqual({ request, xy: .15, context: [64,112,112], model: [64,224,224] });
  expect(plantSegTarget(source, { ...selection, x: 0, y: 0, z: 0, z_stop: 48 })).toMatchObject({ context: [56,104,104], model: [56,208,208] });
  const ds1 = { ...source, metadata: { ...source.metadata, physical_calibration: { axes: "ZYX", spacing: [.235, .075, .075], unit: "µm" } } };
  const crop = centralPlantSegCrop(ds1, selection)!;
  expect(plantSegTarget(ds1,crop)).toMatchObject({ xy: .075, context: [64,208,208], model: [64,208,208] });
  for (const bad of [{...source, derivation: {}}, {...source, metadata: {...source.metadata, sample_semantics: "rgb"}}, {...source, metadata: {...source.metadata, physical_calibration: undefined}}])
    expect(centralPlantSegCrop(bad as ResearchSource, selection)).toBeNull();
  for (const change of [{width:97},{width:20},{z_stop:128},{level:1},{c:2},{x:-1}])
    expect(typeof plantSegTarget(source,{...selection,...change})).toBe("string");
  for (const bad of [{...request,path:"x"}, {...request,source_id:[source.id]}, {...request,selection:{...selection,halo:8}}])
    expect(() => assertPlantSegRequest(bad)).toThrow();
  expect(checkedPlantSegResult(result,request)).toBe(result);
  for (const patch of [{ source_id: "a" }, { arrays:{ labels:{shape:[48,96,96],dtype:"uint16"} } }, {plantseg:{...result.plantseg!,series:0}}])
    expect(() => checkedPlantSegResult({...result,...patch},request)).toThrow();
  expect(() => checkedPlantSegStatus({...ready,path:"hidden"})).toThrow();
  expect(() => checkedPlantSegStatus({...ready,platform_supported:false})).toThrow();
});

it("reviews both installations once and binds the confirmed crop to the opened revision", async () => {
  const bridge = api(), onRun = vi.fn().mockResolvedValue(result), onInspect = vi.fn();
  render(<PlantSegPanel api={bridge as unknown as ResearchDesktopApi} source={source} selection={selection}
    selected={null} busy={false} onSelect={vi.fn()} onRun={onRun} onCancel={vi.fn()} onInspect={onInspect}/>);
  const install = await screen.findByRole("button",{name:"Install PlantSeg setup"});
  expect(bridge.plantsegInstallPlan).not.toHaveBeenCalled();
  fireEvent.click(install);
  const confirm = await screen.findByRole("button",{name:"Download and install"});
  expect(screen.getByText(/Source: Zenodo 7772553/)).toBeVisible();
  expect(bridge.installPlantSegRuntime).not.toHaveBeenCalled();
  expect(bridge.installPlantSegModel).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await screen.findByText("CPU decoder and ovule checkpoint ready.");
  expect(bridge.installPlantSegRuntime).toHaveBeenCalledBefore(bridge.installPlantSegModel);
  const run = screen.getByRole("button",{name:"Run and save cell labels"});
  expect(run).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(run);
  await screen.findByText("38 cells · 11 touch the crop border");
  expect(onRun).toHaveBeenCalledExactlyOnceWith(request, expect.stringMatching(/^plantseg-run:[a-f0-9-]{36}$/));
  fireEvent.click(screen.getByRole("button",{name:"Open 3D labels"}));
  expect(onInspect).toHaveBeenCalledExactlyOnceWith(result);
});

it("attaches progress even on a ready model and allows a failed cancellation to be retried", async () => {
  const bridge = api();
  bridge.plantsegStatus.mockResolvedValue(ready);
  bridge.plantsegInstallProgress.mockResolvedValue({state:"running",phase:"download",completed_bytes:7,total_bytes:100});
  bridge.cancelPlantSegInstall.mockRejectedValueOnce(new Error("Try the request again")).mockResolvedValueOnce(true);
  render(<PlantSegPanel api={bridge as unknown as ResearchDesktopApi} source={source} selection={selection}
    selected={null} busy={false} onSelect={vi.fn()} onRun={vi.fn()} onCancel={vi.fn()} onInspect={vi.fn()}/>);
  expect(await screen.findByRole("progressbar",{name:"PlantSeg installation"})).toBeVisible();
  const cancel=screen.getByRole("button",{name:"Cancel installation"});
  fireEvent.click(cancel);
  await screen.findByRole("alert");
  await waitFor(() => expect(cancel).toBeEnabled());
  fireEvent.click(cancel);
  expect(bridge.cancelPlantSegInstall).toHaveBeenCalledTimes(2);
});
