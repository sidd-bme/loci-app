// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MindGrabPanel } from "./MindGrabPanel";
import { checkedMindGrabReceipt, mindGrabUnavailable } from "../shared/mindgrab";
import type { ResearchSource } from "../shared/research-contracts";

const source: ResearchSource = { id: "a".repeat(32), sha256: "b".repeat(64), name: "Head MRI",
  source_kind: "medical", metadata: { format: "nifti", geometry: { axes: "ZYX", unit: "mm", frame: "LPS",
      affine: [[-1,0,0,4],[0,1,0,5],[0,0,2,6],[0,0,0,1]] }, shape: [4, 6, 5] } };
const receipt = { source_id: source.id, source_sha256: source.sha256, mask_sha256: "c".repeat(64),
  stripped_sha256: "d".repeat(64), voxel_count: 120, brain_voxels: 60, volume_mm3: 120,
  shape_zyx: [4, 6, 5] as [number, number, number], model: "MindGrab" as const, version: "1.1.3" as const };
afterEach(cleanup);

it("requires explicit specimen confirmation, then reopens exported files only on request", async () => {
  const onRun = vi.fn(async () => receipt), onOpen = vi.fn();
  render(<MindGrabPanel source={source} supported busy={false} onRun={onRun} onOpen={onOpen} />);
  const run = screen.getByRole("button", { name: /choose runtime/i }) as HTMLButtonElement;
  expect(run.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /Head MRI/ }));
  fireEvent.click(run);
  expect((await screen.findByRole("status")).textContent).toContain("60 voxels");
  expect(onRun).toHaveBeenCalledOnce();
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Open exported NIfTI files/ }));
  expect(onOpen).toHaveBeenCalledOnce();
});

it("refuses other medical formats, relinked sources, stacks beyond the budget and mismatched receipts", () => {
  expect(mindGrabUnavailable(source)).toBeNull();
  expect(mindGrabUnavailable({ ...source, metadata: { ...source.metadata, format: "dicom" } })).toMatch(/NIfTI/);
  expect(mindGrabUnavailable({ ...source, locator_state: "relink-required" })).toMatch(/Relink/);
  expect(mindGrabUnavailable({ ...source, metadata: { ...source.metadata, shape: [1024,1024,1024] } })).toMatch(/limit/);
  expect(mindGrabUnavailable({ ...source, metadata: { ...source.metadata, estimated_decoded_bytes: 257 * 1024 ** 2 } })).toMatch(/limit/);
  expect(checkedMindGrabReceipt(receipt, source)).toEqual(receipt);
  for (const change of [{ shape_zyx: [5,6,4] }, { volume_mm3: Infinity }, { brain_voxels: 121 },
    { source_sha256: "0".repeat(64) }, { destination: "/local/path" }])
    expect(() => checkedMindGrabReceipt({ ...receipt, ...change }, source)).toThrow(/receipt/);
});

it("displays a saved empty prediction, and accepts only exact zero volume for zero foreground", async () => {
  const empty = { ...receipt, brain_voxels: 0, volume_mm3: 0 };
  expect(checkedMindGrabReceipt(empty, source)).toEqual(empty);
  for (const change of [{ ...empty, volume_mm3: 1e-12 }, { ...receipt, volume_mm3: 0 }, { ...receipt, volume_mm3: 119 }])
    expect(() => checkedMindGrabReceipt(change, source)).toThrow(/receipt volume/);
  expect(checkedMindGrabReceipt({ ...receipt, volume_mm3: 120.00000001 }, source).brain_voxels).toBe(60);
  render(<MindGrabPanel source={source} supported busy={false} onRun={async () => empty} onOpen={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: /choose runtime/i }));
  expect((await screen.findByRole("status")).textContent).toContain("predicted no foreground");
});

it("checks the complete oblique field in world axes including the 0.001 mm rounding allowance", () => {
  const r = Math.SQRT1_2;
  const make = (shape: number[], affine: number[][]): ResearchSource => ({ ...source, metadata: {
    ...source.metadata, shape, geometry: { ...source.metadata.geometry, affine },
  } });
  const rotated = [[r,-r,0,19],[r,r,0,-21],[0,0,1,33],[0,0,0,1]];
  expect(mindGrabUnavailable(make([20,180,180], rotated))).toBeNull();
  expect(mindGrabUnavailable(make([20,182,182], rotated))).toMatch(/256 mm/);
  const axial = (pitch: number) => [[-pitch,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
  expect(mindGrabUnavailable(make([32,24,256], axial(1.000003)))).toBeNull();
  expect(mindGrabUnavailable(make([32,24,256], axial(1.000005)))).toMatch(/256 mm/);
  expect(mindGrabUnavailable(make([32,24,256], axial(0)))).toMatch(/calibrated geometry/);
});
