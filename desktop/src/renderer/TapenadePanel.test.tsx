// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
