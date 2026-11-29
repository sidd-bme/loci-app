// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VolumeRegionPanel } from "./VolumeRegionPanel";
import { boxSection, type RegionBox } from "./volume-region";
import { indexToWorld, mprPlanes, planeGrid } from "./mpr-reslice";
import { labelGeometry, type VolumeLabelPayload } from "./volume-label-display";

const payload = {
  source_offset_xyz: [6, 2, 4], dimensions_xyz: [9, 7, 5], origin_xyz: [20, -10, 3],
  direction_3x3: [0, 1, 0, -1, 0, 0, 0, 0, 1], spacing_xyz: [0.5, 1.5, 3],
  frame: "image", unit: "um", affine_4x4: [[0,-1.5,0,20],[0.5,0,0,-10],[0,0,3,3],[0,0,0,1]],
  source_sha256: "1".repeat(64), source_id: "a".repeat(32), t: 1,
  result: {result_id: "b".repeat(32), revision_hash: "2".repeat(64), label_sha256: "3".repeat(64)},
} as VolumeLabelPayload;
const box: RegionBox = { name: "Corner", start_xyz: [7, 3, 5], stop_xyz: [10, 5, 7], rule: "full" };
afterEach(cleanup);

it("projects the translated anisotropic voxel faces and omits unrelated slices", () => {
  const geometry = labelGeometry(payload);
  const planes = mprPlanes(geometry);
  const centre = indexToWorld(geometry, [2, 2, 2]);
  const expected = [
    [0.5/8, 3.5/8, 0.5/6, 2.5/6],
    [0.5/8, 3.5/8, 1-2.5/4, 1-0.5/4],
    [0.5/6, 2.5/6, 1-2.5/4, 1-0.5/4],
  ];
  for (const [index, plane] of planes.entries()) {
    const points = boxSection(box, payload, plane, planeGrid(geometry, plane, centre));
    expect(points.length).toBe(4);
    const u = points.map(p => p[0]), v = points.map(p => p[1]);
    [Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)].forEach((bound, i) =>
      expect(bound).toBeCloseTo(expected[index][i], 12));
    const outside = planeGrid(geometry, plane, indexToWorld(geometry, [0, 0, 0]));
    expect(boxSection(box, payload, plane, outside)).toEqual([]);
  }
});

it("reopens a named box, locates its extent and clears old membership when edited", async () => {
  const execute = vi.fn(async (operation: string) => ({binding: {schema: "loci.source-grid-boxes/v1", ...payload.result, source_id: payload.source_id,
    source_sha256: payload.source_sha256, selection:{x:6,y:2,z:4,t:1}, dimensions_xyz:payload.dimensions_xyz,
    geometry:{unit:"um", frame:"image", affine:payload.affine_4x4}}, revision: 1, boxes: [box], rows:
    operation === "volume_region_list" ? null : [{label: 4294967295, inside: 1, total: 2, included: false}]}));
  const onBox = vi.fn(), onLocate = vi.fn();
  render(<VolumeRegionPanel payload={payload} execute={execute} onBox={onBox} onLocate={onLocate} />);
  fireEvent.click(screen.getByRole("button", {name: "3D region"}));
  await waitFor(() => expect(screen.getByRole("option", {name: "Corner"})).toBeTruthy());
  fireEvent.change(screen.getByLabelText("Saved box"), {target: {value: "Corner"}});
  expect(await screen.findByText("0 included · 0 fully enclosed · 1 partial · 0 outside")).toBeTruthy();
  expect(onBox).toHaveBeenLastCalledWith(box);
  fireEvent.click(screen.getByText("Show box centre in four panes"));
  expect(onLocate).toHaveBeenCalledWith(box);
  fireEvent.change(screen.getByLabelText("X start"), {target: {value: "8"}});
  expect(screen.queryByRole("table")).toBeNull();
  expect(onBox).toHaveBeenLastCalledWith(null);
  fireEvent.change(screen.getByLabelText("Box name"), {target: {value: "Narrow"}});
  fireEvent.click(screen.getByText("Save named box"));
  await screen.findByRole("table");
  expect(execute).toHaveBeenLastCalledWith("volume_region_save", { source_id: payload.source_id,
    source_sha256: payload.source_sha256, ...payload.result, t: 1, expected_revision: 1,
    box: {...box, name: "Narrow", start_xyz: [8, 3, 5]} });
});
