// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchSource } from "../shared/research-contracts";
import { CARE_PLANARIA_SHA256, assertCarePlanariaRequest, carePlanariaTarget,
  checkedCarePlanariaResult, checkedCarePlanariaRun, checkedCarePlanariaStatus, type CarePlanariaResult } from "../shared/care-planaria";
import { CarePlanariaPanel, type CarePlanariaPanelProps } from "./CarePlanariaPanel";

afterEach(cleanup);
const source: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), name: "Planaria detector stack", source_kind: "native",
  metadata: { selected_series: 2, axes: "TCZYX", dimensions: { t: 3, c: 2, z: 38, y: 1024, x: 1024 },
    levels:[{index:0,dimensions:{t:3,c:2,z:38,y:1024,x:1024,s:1},calibration:{axes:"ZYX",spacing:[3,1,.5],unit:"µm"}}],
    sample_semantics: "none", channel_dtypes: ["uint8", "uint16"], channel_names: ["Other", "Nuclear"],
    physical_calibration: {axes: "ZYX", spacing: [3, 1, .5], unit: "µm"} },
};
const selection = {level: 0, t: 2, c: 1, z: 5, z_stop: 21, y: 368, x: 529, height: 72, width: 104};
const target = {source_id: source.id, source_sha256: source.sha256, series: 2, selection};
const request = {...target, planaria_nuclear_confirmed: true} as const;
const status = {model_id: "care-planaria-3d", platform_supported: true, runtime_ready: true, model_ready: true, ready: true} as const;
const array = {dtype: "float32", shape: [16, 72, 104], sha256: "3".repeat(64)};
const unit = "dimensionless normalized model intensity";
const result: CarePlanariaResult = {
  id: "c".repeat(32), revision_hash: "d".repeat(64), created_at: "now", schema: "loci.research-result/v1",
  kind: "care-planaria-restoration-3d", object_count: 0, source_id: source.id, source_sha256: source.sha256, selection,
  arrays: {image: array, raw: {...array, dtype:"uint16"}, scale: array},
  care_planaria: {schema: "loci.care-planaria-region/v1", model_id: "care-planaria-3d", model_archive_sha256: CARE_PLANARIA_SHA256,
    series: 2, sample: {axes:"ZYX", shape_zyx: [16,72,104], resampled: false, crop_zyx_half_open: [[5,21],[368,440],[529,633]]},
    measured:{voxels_sha256:"7".repeat(64)}, restoration:{location_zyx_sha256:"1".repeat(64),scale_zyx_sha256:"2".repeat(64), valid_for_measured_intensity:false},
    layers:{image:{role:"predicted Laplace location",unit,measured:false},scale:{role:"predicted Laplace scale",unit,measured:false},
      raw:{role:"original detector values",unit:"as supplied detector values", measured:true}}},
};
function props(): CarePlanariaPanelProps {
  return {source,selection,status,selected:null,busy:false,onSelectRegion:vi.fn(),onApplyRegion:vi.fn(),onRefreshStatus:vi.fn(),
    runtimeInstaller: {stardistInstallPlan:vi.fn().mockResolvedValue({platform_supported:true,download_bytes:410_000_000,
      required_free_bytes:2_000_000_000,available_bytes:3_000_000_000}),installStarDistRuntime:vi.fn(),
      stardistInstallProgress:vi.fn().mockResolvedValue(null),cancelStarDistInstall:vi.fn()}, onChooseRuntime:vi.fn(),onChooseArchive:vi.fn(),onInspect:vi.fn(),onPreview:vi.fn(),onRun:vi.fn().mockResolvedValue(result),onCancel:vi.fn()};
}
function run() {
  fireEvent.click(screen.getByRole("button", {name:"Run and save restoration"}));
}
function deferred<T>() {
  let resolve!: (value:T)=>void;
  const promise = new Promise<T>(r=>{resolve=r;});
  return {promise,resolve};
}

it("checks native bounds, dtype, scalar axes, registration and explicit consent", () => {
  expect(carePlanariaTarget(source,selection)).toEqual(target);
  expect(carePlanariaTarget({...source,metadata:{...source.metadata,channel_dtypes:["uint8",">u2"]}},selection)).toEqual(target);
  expect(carePlanariaTarget({...source,metadata:{...source.metadata,physical_calibration:null,levels:[{...source.metadata.levels![0],calibration:null}]}},selection)).toEqual(target);
  for (const change of [{z_stop:undefined}, {z_stop:22}, {width:129}, {height:7}, {height:104,width:96,z_stop:37},
    {t:-1}, {c:0}, {x:1000}, {y:1000}, {level:1}])
    expect(typeof carePlanariaTarget(source,{...selection,...change})).toBe("string");
  for (const bad of [{...source,source_kind:"whole_slide"}, {...source,derivation:{}}, {...source,metadata:{...source.metadata,levels:undefined}}, {...source,metadata:{...source.metadata,levels:[{...source.metadata.levels![0],calibration:{axes:"YX",spacing:[1,1],unit:"µm"}}]}}, {...source,locator_state:"relink-required"},
    {...source,metadata:{...source.metadata,sample_semantics:"RGB"}}, {...source,metadata:{...source.metadata,axes:"TCYX"}}])
    expect(typeof carePlanariaTarget(bad as ResearchSource,selection)).toBe("string");
  assertCarePlanariaRequest(request);
  for (const invalid of [{...request,path:"secret"}, {...request,planaria_nuclear_confirmed:false},
    {...request,source_sha256:"unverified"}, {...request,selection:{...selection,z_stop:22}}, {...request,selection:{...selection,path:"x"}}])
    expect(() => assertCarePlanariaRequest(invalid)).toThrow();
  expect(checkedCarePlanariaStatus(status)).toEqual(status);
  for (const invalid of [{...status,ready:false},{...status,path:"hidden"},{...status,platform_supported:false}])
    expect(()=>checkedCarePlanariaStatus(invalid)).toThrow();
});

it("binds all three layers, source, crop and series; accepts only unpublished cancellation", () => {
  expect(checkedCarePlanariaResult(result,target)).toBe(result);
  const receipt = result.care_planaria;
  for (const change of [{kind:"segmentation"},{source_sha256:"a".repeat(64)}, {selection:{...selection,t:0}},
    {arrays:{...result.arrays,scale:{...array,shape:[72,16,104]}}}, {care_planaria:{...receipt,series:0}},
    {care_planaria:{...receipt,layers:{...receipt.layers,scale:receipt.layers.image}}},
    {care_planaria:{...receipt,sample:{...receipt.sample,crop_zyx_half_open:[[0,16],[368,440],[529,633]]}}}])
    expect(()=>checkedCarePlanariaResult({...result,...change},target)).toThrow();
  const job = {id:"e".repeat(32), operation:"care_planaria_restore",result_ids:[],state:"cancelled",cancel_requested:true,
    request:{source_id:source.id,task_request:request},request_key:"care-planaria-run:123"};
  expect(checkedCarePlanariaRun({job},target)).toBeNull();
  expect(()=>checkedCarePlanariaRun({job},target,"a different key")).toThrow();
  expect(()=>checkedCarePlanariaRun({job:{...job,request:{...job.request,task_request:{...request,series:1}}}},target)).toThrow();
  for (const reply of [{job,result}, {job:{...job,result_ids:[result.id]}}, {job:{...job,state:"queued"}},
    {job:{...job,operation:"another_model"}}, {result,measurements:[{}]}])
    expect(()=>checkedCarePlanariaRun(reply,target)).toThrow();
  expect(checkedCarePlanariaRun({result,measurements:[], job:{...job,state:"succeeded",result_ids:[result.id]}},target)).toBe(result);
});

it("keeps optional setup user initiated and shows the actual source/ROI and detector units", async () => {
  const p = props();
  const mount = render(<CarePlanariaPanel {...p} sourceView={<figure aria-label="Current native source image"/>}
    status={{...status, runtime_ready:false, model_ready:false,ready:false}}/>);
  expect(screen.getByRole("figure",{name:"Current native source image"})).toBeVisible();
  expect(screen.getByText(/X 530–633, Y 369–440, Z 6–21/)).toBeVisible();
  expect(screen.getByText(/16 × 72 × 104.*Spacing 3 × 1 × 0.5 µm/)).toBeVisible();
  expect(screen.getByText(/original uint16 layer/)).toBeVisible();
  expect(p.runtimeInstaller.installStarDistRuntime).not.toHaveBeenCalled(); expect(p.onChooseRuntime).not.toHaveBeenCalled(); expect(p.onChooseArchive).not.toHaveBeenCalled();
  expect(screen.getByRole("button",{name:"Run and save restoration"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"Select region on source image"}));
  expect(p.onSelectRegion).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button",{name:/Choose installed CPU/}));
  await waitFor(()=>expect(screen.getByRole("button",{name:/Choose local/})).toBeEnabled());
  fireEvent.click(screen.getByRole("button",{name:/Choose local/}));
  await waitFor(()=>expect(p.onChooseArchive).toHaveBeenCalledOnce());
  mount.rerender(<CarePlanariaPanel {...p}/>);
  const restore = screen.getByRole("button",{name:"Run and save restoration"});
  await waitFor(()=>expect(restore).toBeEnabled());
  expect(restore).toHaveAccessibleDescription(/low-light Planaria nuclear fluorescence/);
  expect(p.onRun).not.toHaveBeenCalled();
  run();
  await screen.findByRole("button",{name:"Open saved restoration"});
  expect(p.onRun).toHaveBeenCalledExactlyOnceWith(request,expect.stringMatching(/^care-planaria-run:[a-f0-9-]{36}$/));
  fireEvent.click(screen.getByRole("button",{name:"Open saved restoration"}));
  await waitFor(()=>expect(p.onInspect).toHaveBeenCalledExactlyOnceWith(result, "image"));
});

it("downloads the publisher demo only on request and routes cancellation to the checkpoint transfer", async () => {
  const p = props();
  let stop!: (e: Error) => void;
  const download = new Promise<void>((_, reject) => { stop = reject; });
  const demo = { install: vi.fn().mockReturnValue(download), cancel: vi.fn().mockResolvedValue(true) };
  render(<CarePlanariaPanel {...p} status={{...status, model_ready:false, ready:false}} demoDownload={demo}/>);
  const button = screen.getByRole("button", {name:"Download demo checkpoint (3.7 MB)"});
  expect(demo.install).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(demo.install).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByRole("button", {name:"Cancel download"}));
  await screen.findByText("Cancellation requested");
  expect(demo.cancel).toHaveBeenCalledOnce();
  expect(p.onCancel).not.toHaveBeenCalled();
  stop(new Error("CARE checkpoint download cancelled."));
  expect(await screen.findByText("Checkpoint download cancelled.")).toHaveAttribute("role", "status");
  expect(screen.getByRole("button", {name:"Download demo checkpoint (3.7 MB)"})).toBeEnabled();
});

it("applies six precise native coordinates from an oversized selection only on explicit submit", () => {
  const p = props();
  render(<CarePlanariaPanel {...p} selection={{...selection,x:0,y:0,z:0,width:1024,height:1024,z_stop:38}}/>);
  fireEvent.click(screen.getByText("Edit native region"));
  expect(p.onApplyRegion).not.toHaveBeenCalled();
  for (const [label, n] of [["First X",530],["First Y",369],["First Z",6],["Width",104],["Height",72],["Depth",16]] as const)
    fireEvent.change(screen.getByRole("spinbutton",{name:label}),{target:{value:String(n)}});
  fireEvent.click(screen.getByRole("button",{name:"Apply region"}));
  expect(p.onApplyRegion).toHaveBeenCalledExactlyOnceWith({x:529,y:368,z:5,width:104,height:72,z_stop:21});
  fireEvent.change(screen.getByRole("spinbutton",{name:"First X"}),{target:{value:"1000"}});
  fireEvent.click(screen.getByRole("button",{name:"Apply region"}));
  expect(screen.getByRole("alert")).toHaveTextContent(/inside the source/);
  expect(p.onApplyRegion).toHaveBeenCalledOnce();
});

it("reviews download size and free disk before installing the shared runtime only", async () => {
  const p = props(), done = deferred<void>();
  const r = p.runtimeInstaller;
  const pendingStatus = {...status,ready:false,runtime_ready:false,model_ready:false};
  r.installStarDistRuntime = vi.fn().mockReturnValue(done.promise);
  r.cancelStarDistInstall = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<CarePlanariaPanel {...p} status={pendingStatus}/>);
  await waitFor(() => expect(r.stardistInstallPlan).toHaveBeenCalledOnce()); expect(r.installStarDistRuntime).not.toHaveBeenCalled();
  await screen.findByRole("region",{name:"CPU runtime setup"});
  expect(screen.getByText(/410.0 MB download.*2.00 GB free space required.*3.00 GB available/)).toBeVisible();
  expect(screen.getByText(/BSD-3-Clause.*Apache-2.0/)).toBeVisible();
  expect(r.installStarDistRuntime).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"Install shared CPU runtime"}));
  await screen.findByRole("progressbar",{name:"Shared CPU runtime installation"});
  const cancel = screen.getByRole("button",{name:"Cancel runtime installation"});
  fireEvent.click(cancel);
  await screen.findByText(/Cancellation was not accepted/);
  fireEvent.click(cancel);
  await waitFor(()=>expect(cancel).toBeDisabled());
  await act(async()=>done.resolve());
  expect(p.onRefreshStatus).toHaveBeenCalledOnce();
  expect(p.onChooseArchive).not.toHaveBeenCalled();
});

it("offers offline selection when disk is insufficient and attaches to an active shared install on reopening", async () => {
  const p = props(), r = p.runtimeInstaller;
  r.stardistInstallPlan = vi.fn().mockResolvedValue({download_bytes:0,required_free_bytes:1000,available_bytes:0,platform_supported:true});
  const mount = render(<CarePlanariaPanel {...p} status={{...status,ready:false,runtime_ready:false}}/>);
  expect(await screen.findByRole("button",{name:"Install shared CPU runtime"})).toBeDisabled();
  expect(screen.getByRole("button",{name:/Choose installed CPU/})).toBeEnabled();
  mount.unmount();
  r.stardistInstallProgress = vi.fn().mockResolvedValue({phase:"download",state:"running",completed_bytes:300,total_bytes:1000});
  r.cancelStarDistInstall = vi.fn().mockRejectedValueOnce(new Error("Try cancellation again")).mockResolvedValueOnce(true);
  render(<CarePlanariaPanel {...p}/>);
  await screen.findByRole("progressbar",{name:"Shared CPU runtime installation"});
  const cancel = screen.getByRole("button",{name:"Cancel runtime installation"});
  fireEvent.click(cancel);
  await screen.findByText("Try cancellation again");
  expect(cancel).toBeEnabled();
  fireEvent.click(cancel);
  await waitFor(()=>expect(cancel).toBeDisabled());
  expect(r.installStarDistRuntime).not.toHaveBeenCalled();
});

it("previews paired native detector and restored planes without saving", async () => {
  const p = props();
  const raw = "data:image/png;base64,YQ==", restored = "data:image/png;base64,Yg==";
  p.onPreview = vi.fn().mockResolvedValue({raw, restored, nativeZ:13});
  const mount = render(<CarePlanariaPanel {...p}/>);
  const button = screen.getByRole("button",{name:"Preview restoration"});
  expect(button).toBeEnabled();
  expect(button).toHaveAccessibleDescription(/low-light Planaria nuclear fluorescence/);
  fireEvent.click(button);
  expect(await screen.findByRole("img",{name:"Original detector signal"})).toHaveAttribute("src",raw);
  expect(screen.getByRole("img",{name:"Predicted CARE intensity"})).toHaveAttribute("src",restored);
  expect(p.onPreview).toHaveBeenCalledExactlyOnceWith(request,expect.stringMatching(/^care-planaria-preview:[a-f0-9-]{36}$/));
  expect(p.onRun).not.toHaveBeenCalled();
  expect(screen.queryByRole("button",{name:"Open saved restoration"})).toBeNull();
  mount.rerender(<CarePlanariaPanel {...p} selection={{...selection,x:selection.x+1}}/>);
  expect(screen.queryByRole("img",{name:"Predicted CARE intensity"})).toBeNull();
});

it("opens each registered layer from a cold saved result", async () => {
  const p = props(); render(<CarePlanariaPanel {...p} selected={result}/>);
  const select = screen.getByRole("combobox",{name:"Saved layer"});
  for (const field of ["scale","raw"]) {
    fireEvent.change(select,{target:{value:field}});
    const open = screen.getByRole("button",{name:"Open saved restoration"});
    fireEvent.click(open);
    await waitFor(()=>expect(open).toBeEnabled());
    expect(p.onInspect).toHaveBeenLastCalledWith(result,field);
  }
});

it("retains cancellation while queued or busy; an accepted request can still finish with a saved result", async () => {
  const p = props(), job = deferred<CarePlanariaResult | null>();
  p.onRun = vi.fn().mockReturnValue(job.promise);
  p.onCancel = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const mount = render(<CarePlanariaPanel {...p}/>);
  run();
  mount.rerender(<CarePlanariaPanel {...p} busy/>);
  const cancel = screen.getByRole("button",{name:"Cancel restoration"});
  fireEvent.click(cancel);
  await screen.findByText(/Cancellation was not accepted/);
  expect(cancel).toBeEnabled();
  fireEvent.click(cancel);
  await screen.findByText(/Cancellation requested/);
  expect(cancel).toBeDisabled();
  expect(screen.queryByText("Restoration cancelled.")).not.toBeInTheDocument();
  expect(p.onCancel).toHaveBeenCalledWith(vi.mocked(p.onRun).mock.calls[0][1]);
  await act(async()=>job.resolve(result));
  expect(await screen.findByRole("button",{name:"Open saved restoration"})).toBeVisible();
});

it("shows confirmed cancellation only on completion and drops stale results when the source selection changes", async () => {
  const p = props(), job = deferred<CarePlanariaResult | null>();
  p.onRun = vi.fn().mockResolvedValueOnce(null).mockReturnValueOnce(job.promise);
  const mount = render(<CarePlanariaPanel {...p}/>);
  run();
  await screen.findByText("Restoration cancelled.");
  run();
  mount.rerender(<CarePlanariaPanel {...p} source={{...source, id:"f".repeat(32), name:"Other image"}} selected={result}/>);
  expect(screen.getByRole("button",{name:"Run and save restoration"})).toBeDisabled();
  expect(screen.getByRole("button",{name:"Cancel restoration"})).toBeEnabled();
  await act(async()=>job.resolve(result));
  expect(screen.queryByRole("button",{name:"Open saved restoration"})).not.toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Run and save restoration"})).toBeEnabled();
  expect(p.onRun).toHaveBeenCalledTimes(2);
  mount.rerender(<CarePlanariaPanel {...p} selected={result} selection={{...selection,t:0}}/>);
  expect(screen.queryByRole("button",{name:"Open saved restoration"})).not.toBeInTheDocument();
  mount.rerender(<CarePlanariaPanel {...p} selected={result}/>);
  expect(screen.getByRole("button",{name:"Open saved restoration"})).toBeEnabled();
});
