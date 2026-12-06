// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSource } from "../shared/research-contracts";
import { assertTapenadeRequest, checkedTapenadeResult, tapenadeTarget } from "../shared/tapenade";
import { TapenadePanel } from "./TapenadePanel";
afterEach(cleanup);
const source: ResearchSource = { id: "a".repeat(32), sha256: "b".repeat(64), name: "Native stack", source_kind:"native",
  metadata: { selected_series: 0, axes: "TCZYX", dimensions: { t:2,c:2,z:40,y:384,x:416,s:1 }, sample_semantics: "none",
    physical_calibration: { axes:"ZYX", spacing:[700,700,700],unit:"nm" }, channel_dtypes:["uint16","uint16"] } };
const selection = { level:0,t:1,c:1,z:19,x:0,y:0,width:416,height:384 };
const target = { source_id:source.id, source_sha256:source.sha256, series:0, selection:{...selection,z:0,z_stop:40} };
const result: ResearchResult = { schema:"loci.research-result/v1",id:"c".repeat(32),source_id:source.id,source_sha256:source.sha256,kind:"tapenade-nuclei-3d",
  created_at:"now",revision_hash:"d".repeat(64),object_count:951,selection:target.selection,arrays:{labels:{shape:[40,384,416]}} };
it("binds a calibrated native grid, selected channel, time and a bounded native crop", () => {
  expect(tapenadeTarget(source,selection)).toEqual(target);
  const crop = {...selection,z:7,z_stop:27,x:12,width:44};
  expect(tapenadeTarget(source,crop)).toEqual({...target,selection:crop});
  expect(typeof tapenadeTarget({...source,derivation:{}},selection)).toBe("string");
  expect(typeof tapenadeTarget({...source,metadata:{...source.metadata,physical_calibration:{axes:"ZYX",spacing:[1,.7,.7],unit:"um"}}},selection)).toBe("string");
  for (const bad of [{width:512},{width:31},{z_stop:30},{c:2},{level:1}]) expect(typeof tapenadeTarget(source,{...selection,...bad})).toBe("string");
  expect(() => assertTapenadeRequest({...target,path:"/forged.zip"})).toThrow();
  expect(() => assertTapenadeRequest({...target,selection:{...target.selection,model:"x"}})).toThrow();
  expect(() => checkedTapenadeResult({...result,source_sha256:"0".repeat(64)},target)).toThrow();
  expect(() => checkedTapenadeResult({...result,arrays:{labels:{shape:[40,416,384]}}},target)).toThrow();
});
it("requires explicit setup, specimen confirmation and one run before opening the saved revision", async () => {
  const base={platform_supported:true,model_ready:false,runtime_ready:false,ready:false};
  const api={tapenadeStatus:vi.fn().mockResolvedValue(base),setupTapenade:vi.fn()
    .mockResolvedValueOnce({...base,runtime_ready:true}).mockResolvedValueOnce({...base,runtime_ready:true,model_ready:true,ready:true})} as unknown as ResearchDesktopApi;
  const onRun=vi.fn().mockResolvedValue(result),onInspect=vi.fn();
  render(<TapenadePanel api={api} source={source} selection={selection} busy={false} selected={null} onChannel={vi.fn()} onTime={vi.fn()} onRun={onRun} onInspect={onInspect} />);
  const run=screen.getByRole("button",{name:"Run and save nuclear labels"});
  expect(run).toBeDisabled();
  fireEvent.click(await screen.findByRole("button",{name:"Choose CPU environment…"}));
  await screen.findByText("CPU environment verified");
  fireEvent.click(screen.getByRole("button",{name:"Choose checkpoint ZIP…"}));
  await screen.findByText("CPU environment registered · checkpoint verified.");
  expect(onRun).not.toHaveBeenCalled(); expect(run).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(run);
  expect(await screen.findByText(/951 nuclear instances/)).toBeInTheDocument(); expect(onRun).toHaveBeenCalledExactlyOnceWith(target);
  fireEvent.click(screen.getByRole("button",{name:"Open 3D labels"})); await waitFor(()=>expect(onInspect).toHaveBeenCalledExactlyOnceWith(result));
});

function managedTapenadeApi() {
  const needsSetup = { platform_supported: true, runtime_ready: false, model_ready: false, ready: false };
  const runtimeReady = { ...needsSetup, runtime_ready: true };
  const ready = { ...runtimeReady, model_ready: true, ready: true };
  return {
    needsSetup,
    runtimeReady,
    ready,
    api: {
      tapenadeStatus: vi.fn().mockResolvedValue(needsSetup),
      setupTapenade: vi.fn().mockResolvedValue(null),
      stardistInstallPlan: vi.fn().mockResolvedValue({
        platform_supported: true,
        download_bytes: 432_214_228,
        required_free_bytes: 4_294_967_296,
        available_bytes: 20_000_000_000,
      }),
      installStarDistRuntime: vi.fn().mockResolvedValue(runtimeReady),
      installTapenadeModel: vi.fn().mockResolvedValue(ready),
      stardistInstallProgress: vi.fn().mockResolvedValue(null),
      cancelStarDistInstall: vi.fn().mockResolvedValue(true),
    },
  };
}

it("reviews actual size, disk space, Zenodo 14748083 checksum and terms before managed 3D install", async () => {
  const { api } = managedTapenadeApi();
  render(
    <TapenadePanel
      api={api as unknown as ResearchDesktopApi}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onTime={vi.fn()}
      onRun={vi.fn()}
      onInspect={vi.fn()}
    />,
  );
  const start = await screen.findByRole("button", { name: "Install StarDist setup" });
  expect(api.stardistInstallPlan).not.toHaveBeenCalled();
  expect(api.installStarDistRuntime).not.toHaveBeenCalled();
  expect(api.installTapenadeModel).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Choose CPU environment…" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Choose checkpoint ZIP…" })).toBeVisible();

  fireEvent.click(start);
  expect(await screen.findByText(/444\.8 MB download.*432\.2 MB shared CPU environment \+ 12\.6 MB checkpoint/)).toBeVisible();
  expect(screen.getByText(/CPU runtime needs 4\.29 GB free\. 20 GB available\./)).toBeVisible();
  expect(screen.getByText(/Source: Zenodo 14748083/)).toBeVisible();
  expect(screen.getByText(/c1b109a68525…8ac8/)).toBeVisible();
  expect(screen.getByText(/Runs on local CPU\. Tapenade weights are CC BY 4\.0.*MIT.*BSD-3-Clause/)).toBeVisible();
  expect(api.installStarDistRuntime).not.toHaveBeenCalled();
  expect(api.installTapenadeModel).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Download and install" }));
  await screen.findByText("CPU environment registered · checkpoint verified.");
  expect(api.installStarDistRuntime).toHaveBeenCalledTimes(1);
  expect(api.installStarDistRuntime).toHaveBeenCalledBefore(api.installTapenadeModel);
  expect(api.installTapenadeModel).toHaveBeenCalledTimes(1);
});

it("blocks managed 3D install when free space is insufficient and recovers on Check again", async () => {
  const { api } = managedTapenadeApi();
  api.stardistInstallPlan.mockResolvedValueOnce({
    platform_supported: true,
    download_bytes: 432_214_228,
    required_free_bytes: 4_294_967_296,
    available_bytes: 500_000_000,
  });
  render(
    <TapenadePanel
      api={api as unknown as ResearchDesktopApi}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onTime={vi.fn()}
      onRun={vi.fn()}
      onInspect={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Install StarDist setup" }));
  const confirm = await screen.findByRole("button", { name: "Download and install" });
  expect(confirm).toBeDisabled();
  expect(screen.getByText("Free up space for the CPU runtime and check again.")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(api.stardistInstallPlan).toHaveBeenCalledTimes(2);
  expect(api.installStarDistRuntime).not.toHaveBeenCalled();
});

it("shows live progress, stops before downloading Tapenade weights on cancel, and resumes checkpoint-only download", async () => {
  const { api, runtimeReady } = managedTapenadeApi();
  let finishRuntime!: (status: typeof runtimeReady) => void;
  api.installStarDistRuntime.mockReturnValueOnce(new Promise(resolve => { finishRuntime = resolve; }));
  api.stardistInstallProgress
    .mockResolvedValueOnce(null)
    .mockResolvedValue({ state: "running", phase: "download", completed_bytes: 100_000_000, total_bytes: 432_214_228 });
  api.cancelStarDistInstall.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

  render(
    <TapenadePanel
      api={api as unknown as ResearchDesktopApi}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onTime={vi.fn()}
      onRun={vi.fn()}
      onInspect={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Install StarDist setup" }));
  fireEvent.click(await screen.findByRole("button", { name: "Download and install" }));
  expect(await screen.findByText("100 MB of 432.2 MB")).toBeVisible();
  expect(screen.getByRole("progressbar", { name: "StarDist installation" })).toHaveAttribute("value", "100000000");

  fireEvent.click(screen.getByRole("button", { name: "Cancel installation" }));
  expect(await screen.findByText("Waiting for the current step to finish.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel installation" }));
  expect(api.cancelStarDistInstall).toHaveBeenCalledTimes(2);

  await act(async () => finishRuntime(runtimeReady));
  expect(screen.getByText("Installation stopped. You can resume setup at any time.")).toBeVisible();
  expect(screen.getByText("CPU environment verified")).toBeVisible();
  expect(api.installTapenadeModel).not.toHaveBeenCalled();

  // Resuming now skips the shared runtime and asks only to confirm the 12.6 MB Zenodo ZIP.
  fireEvent.click(screen.getByRole("button", { name: "Download checkpoint" }));
  expect(await screen.findByText("12.6 MB download for stardist_tapenade_model.zip.")).toBeVisible();
  expect(api.stardistInstallPlan).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Download and install" }));
  await screen.findByText("CPU environment registered · checkpoint verified.");
  expect(api.installStarDistRuntime).toHaveBeenCalledTimes(1);
  expect(api.installTapenadeModel).toHaveBeenCalledTimes(1);
});

it("handles unmount mid-install and reattaches to an active shared install started elsewhere", async () => {
  const { api, runtimeReady } = managedTapenadeApi();
  let finishRuntime!: (status: typeof runtimeReady) => void;
  api.installStarDistRuntime.mockReturnValueOnce(new Promise(resolve => { finishRuntime = resolve; }));

  const first = render(
    <TapenadePanel
      api={api as unknown as ResearchDesktopApi}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onTime={vi.fn()}
      onRun={vi.fn()}
      onInspect={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Install StarDist setup" }));
  fireEvent.click(await screen.findByRole("button", { name: "Download and install" }));
  first.unmount();
  await act(async () => finishRuntime(runtimeReady));
  expect(api.installTapenadeModel).not.toHaveBeenCalled();

  // Re-mounting while another panel's shared StarDist install is active attaches to progress and refreshes on finish.
  let activeProgress: { state: "running"; phase: "unpack"; completed_bytes: number; total_bytes: number } | null = {
    state: "running",
    phase: "unpack",
    completed_bytes: 432_214_228,
    total_bytes: 432_214_228,
  };
  api.stardistInstallProgress.mockImplementation(async () => activeProgress);
  api.tapenadeStatus
    .mockResolvedValueOnce({ platform_supported: true, runtime_ready: false, model_ready: false, ready: false })
    .mockResolvedValueOnce(runtimeReady);

  render(
    <TapenadePanel
      api={api as unknown as ResearchDesktopApi}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onTime={vi.fn()}
      onRun={vi.fn()}
      onInspect={vi.fn()}
    />,
  );
  expect(await screen.findByText("Unpacking the shared StarDist setup…")).toBeVisible();
  expect(screen.getByRole("button", { name: "Cancel installation" })).toBeEnabled();
  activeProgress = null;
  expect(await screen.findByText("CPU environment verified", {}, { timeout: 2000 })).toBeVisible();
});
