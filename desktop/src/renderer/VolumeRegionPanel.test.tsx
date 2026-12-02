// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VolumeRegionPanel } from "./VolumeRegionPanel";
import { boxSection, sphereSection, type RegionSphere, type RegionBox } from "./volume-region";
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
  const execute = vi.fn(async (operation: string) => operation === "volume_region_export" ? {rows: 1} : ({binding: {schema: "loci.source-grid-boxes/v1", ...payload.result, source_id: payload.source_id,
    source_sha256: payload.source_sha256, selection:{x:6,y:2,z:4,t:1}, dimensions_xyz:payload.dimensions_xyz,
    geometry:{unit:"um", frame:"image", affine:payload.affine_4x4}}, revision: 1, saved_region_sha256: "a".repeat(64), boxes: [box], rows:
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
  fireEvent.click(screen.getByRole("button", {name: "Export membership JSON…"}));
  expect(execute).toHaveBeenLastCalledWith("volume_region_export", {source_id:payload.source_id,
    source_sha256:payload.source_sha256, ...payload.result, t:1, expected_revision:1,
    box, saved_region_sha256:"a".repeat(64)});
  await waitFor(() => expect((screen.getByLabelText("X start") as HTMLInputElement).matches(":disabled")).toBe(false));
  fireEvent.change(screen.getByLabelText("X start"), {target: {value: "8"}});
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button", {name: "Export membership JSON…"})).toBeNull();
  expect(onBox).toHaveBeenLastCalledWith(null);
  fireEvent.change(screen.getByLabelText("Box name"), {target: {value: "Narrow"}});
  fireEvent.click(screen.getByText("Save named box"));
  await screen.findByRole("table");
  expect(execute).toHaveBeenLastCalledWith("volume_region_save", { source_id: payload.source_id,
    source_sha256: payload.source_sha256, ...payload.result, t: 1, expected_revision: 1,
    box: {...box, name: "Narrow", start_xyz: [8, 3, 5]} });
});

it("uses physical section radii on rotated orthogonal panes and clips to the retained extent", () => {
  const geometry = labelGeometry(payload);
  const sphere: RegionSphere = {name:"Surface", rule:"any", center_source_xyz:[6, 2, 4], unit:"um", radius:3};
  for (const plane of mprPlanes(geometry)) {
    const grid = planeGrid(geometry, plane, payload.origin_xyz);
    const section = sphereSection(sphere, payload, plane, grid)!;
    expect(section.rx * (grid.uMax-grid.uMin)).toBeCloseTo(3, 12);
    expect(section.ry * (grid.vMax-grid.vMin)).toBeCloseTo(3, 12);
    expect(section.extent.length).toBe(4);
  }
  const axial = mprPlanes(geometry)[0], grid = planeGrid(geometry, axial, payload.origin_xyz);
  const off = sphereSection(sphere, payload, axial, {...grid, normalPosition:grid.normalPosition + 1.8})!;
  expect(off.rx * (grid.uMax-grid.uMin)).toBeCloseTo(2.4, 12);
  expect(sphereSection(sphere, payload, axial, {...grid, normalPosition:grid.normalPosition + 3})!.rx).toBe(0);
  expect(sphereSection(sphere, payload, axial, {...grid, normalPosition:grid.normalPosition + 3.01})).toBeNull();
});
it("loads a saved physical sphere, locates its source anchor and saves its radius in the same unit", async () => {
  const sphere: RegionSphere = {name:"Near edge", rule:"any", center_source_xyz:[7, 3, 5], unit:"um", radius:2.1};
  const execute = vi.fn(async (operation:string) => {
    const spherical = operation.startsWith("volume_sphere");
    return {binding: {schema: spherical ? "loci.physical-spheres/v1" : "loci.source-grid-boxes/v1", ...payload.result,
      source_id:payload.source_id, source_sha256:payload.source_sha256, selection:{x:6,y:2,z:4,t:1},
      dimensions_xyz:payload.dimensions_xyz, geometry:{unit:"um",frame:"image",affine:payload.affine_4x4}},
      revision:spherical ? 1 : 0, ...(spherical ? {spheres:[sphere]} : {boxes:[]}),
      rows:operation.endsWith("_list") ? null : [{label:42,inside:1,total:2,included:true}]};
  });
  const onLocate = vi.fn();
  render(<VolumeRegionPanel payload={payload} execute={execute} onBox={vi.fn()} onLocate={onLocate}/>);
  fireEvent.click(screen.getByRole("button",{name:"3D region"}));
  await waitFor(() => expect((screen.getByLabelText("Region shape") as HTMLSelectElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("Region shape"),{target:{value:"sphere"}});
  await screen.findByText("Near edge");
  fireEvent.change(screen.getByLabelText("Saved sphere"),{target:{value:"Near edge"}});
  fireEvent.click(await screen.findByText("Show sphere centre in four panes"));
  expect(onLocate).toHaveBeenCalledWith(sphere);
  fireEvent.change(screen.getByLabelText("Sphere radius"),{target:{value:"2.8"}});
  fireEvent.change(screen.getByLabelText("Sphere name"),{target:{value:"Expanded"}});
  fireEvent.click(screen.getByText("Save named sphere"));
  await screen.findByRole("table",{name:"Sphere membership"});
  expect(execute).toHaveBeenLastCalledWith("volume_sphere_save", expect.objectContaining({
    expected_revision:1,sphere:{...sphere,radius:2.8,name:"Expanded"}
  }));
});

it("measures whole-result bounds in large-volume detail mode rather than the displayed crop", async () => {
  const detailPayload: VolumeLabelPayload = {
    ...payload,
    schema: "loci.volume-label-region/v1",
    region: {
      level: 0,
      source_extent_xyzxyz: [7, 9, 3, 4, 5, 6],
      artifact_sha256: "4".repeat(64),
      result_offset_xyz: [1, 1, 1],
      result_dimensions_xyz: [9, 7, 5],
    },
  };
  const execute = vi.fn(async (operation: string) => ({
    binding: {
      schema: "loci.source-grid-boxes/v1",
      ...detailPayload.result,
      source_id: detailPayload.source_id,
      source_sha256: detailPayload.source_sha256,
      selection: { x: 6, y: 2, z: 4, t: 1 },
      dimensions_xyz: [9, 7, 5],
      geometry: { unit: "um", frame: "image", affine: detailPayload.affine_4x4 },
    },
    revision: 0,
    boxes: [],
    rows: operation === "volume_region_list" ? null : [{ label: 17, inside: 1, total: 145, included: true }],
  }));
  render(<VolumeRegionPanel payload={detailPayload} execute={execute} onBox={vi.fn()} onLocate={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "3D region" }));
  expect(await screen.findByText(/complete retained result, not the displayed detail crop/)).toBeTruthy();
  await waitFor(() => expect((screen.getByLabelText("X start") as HTMLInputElement).disabled).toBe(false));
  expect((screen.getByLabelText("X start") as HTMLInputElement).value).toBe("6");
  expect((screen.getByLabelText("X stop") as HTMLInputElement).value).toBe("15");
  fireEvent.click(screen.getByText("Inspect box"));
  expect(await screen.findByText("1 included · 0 fully enclosed · 1 partial · 0 outside")).toBeTruthy();
  expect(execute).toHaveBeenLastCalledWith("volume_region_inspect", expect.objectContaining({
    label_sha256: detailPayload.result.label_sha256,
    box: expect.objectContaining({ start_xyz: [6, 2, 4], stop_xyz: [15, 9, 9] }),
  }));
});
