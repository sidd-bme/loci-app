// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VolumeContactPanel, type StrokeController } from "./VolumeContactPanel";
import type { VolumeLabelPayload } from "./volume-label-display";
import { checkMeasurements, checkPreview, checkSave, type Edit, type Measurements } from "./volume-contact-data";

const high = 4294967295;
const payload = {
  source_offset_xyz: [6, 2, 4], dimensions_xyz: [9, 7, 5], spacing_xyz: [0.5, 1.5, 3],
  unit: "um", affine_4x4: [[0,-1.5,0,20],[0.5,0,0,-10],[0,0,3,3],[0,0,0,1]],
  source_sha256: "1".repeat(64), source_id: "a".repeat(32), t: 1,
  result: { result_id: "b".repeat(32), revision_hash: "2".repeat(64), label_sha256: "3".repeat(64) },
} as VolumeLabelPayload;
const binding = { ...payload.result, source_id: payload.source_id, source_sha256: payload.source_sha256, t: 1 };
const measurements: Measurements = {
  binding, unit: "um",
  objects: [
    { label: 7, voxels: 2, volume: 4.5, anchor_xyz: [6, 2, 4] },
    { label: high, voxels: 1, volume: 2.25, anchor_xyz: [7, 2, 4] },
  ],
  contacts: [{ a: 7, b: high, faces_xyz: [1,1,0], area: 6, anchor_a_xyz: [6,2,4], anchor_b_xyz: [7,2,4] }],
};
const preview = { binding, changed_voxels: 1, output_sha256: "4".repeat(64) };
const saved = { binding, result_id: "c".repeat(32), revision_hash: "5".repeat(64), label_sha256: preview.output_sha256, changed_voxels: 1 };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const button = (name: string) => screen.queryByRole("button", { name });
const input = (name: string) => (screen.getByLabelText(name) as HTMLInputElement).value;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function fixture() {
  const execute = vi.fn(async (operation: string): Promise<unknown> => {
    if (operation === "volume_contacts") return measurements;
    if (operation === "volume_relabel_preview") return preview;
    if (operation === "volume_relabel") return saved;
    if (operation === "volume_contacts_export") return { cancelled: false, filename: "pairs.csv" };
    throw new Error("Unexpected operation");
  });
  return { payload, execute, selectedLabel: 7, onLocate: vi.fn(), onCorrected: vi.fn(), getCrosshair: vi.fn(() => [14, 8, 8] as [number,number,number]) };
}
async function openPanel() {
  click("Object contacts");
  await screen.findByRole("table");
}
afterEach(cleanup);

it("queries once per expanded grid, locates either side using absolute source XYZ and exports the complete revision", async () => {
  const props = fixture();
  render(<VolumeContactPanel {...props}/>);
  expect(props.execute).not.toHaveBeenCalled();
  await openPanel();
  expect(props.execute).toHaveBeenCalledWith("volume_contacts", binding);
  expect(screen.getByText("Area (µm²)")).toBeTruthy();
  expect(screen.getByText("1, 1, 0")).toBeTruthy();
  click(`Locate object 7 next to ${high}`);
  click(`Locate object ${high} next to 7`);
  expect(props.onLocate.mock.calls).toEqual([[7,[6,2,4]],[high,[7,2,4]]]);
  click("Objects");
  expect(screen.getByText("Volume (µm³)")).toBeTruthy();
  change("Filter by label ID", String(high));
  expect(button("Locate object 7")).toBeNull();
  click("Locate object " + high);
  expect(props.onLocate).toHaveBeenLastCalledWith(high, [7,2,4]);
  click("Export CSV…");
  await screen.findByText("Exported pairs.csv");
  expect(props.execute).toHaveBeenLastCalledWith("volume_contacts_export", binding);
  click("Object contacts");
  expect(screen.queryByRole("table")).toBeNull();
  await openPanel();
  expect(props.execute).toHaveBeenCalledTimes(2);
});

it("keeps the preview tied to its exact box, target, revision and digest before saving a child", async () => {
  const props = fixture();
  render(<VolumeContactPanel {...props}/>);
  await openPanel();
  click("Correct labels");
  expect(input("From label")).toBe("7");
  expect(input("To label")).toBe("0");
  expect(input("X start")).toBe("6");
  expect(button("Save new result")).toBeNull();
  click("Use crosshair");
  expect(input("Z start")).toBe("8");
  expect(input("Z stop")).toBe("9");
  change("From label", "0");
  change("To label", String(high));
  click("Preview correction");
  await screen.findByText("1 voxel");
  expect(props.execute).toHaveBeenLastCalledWith("volume_relabel_preview", {
    ...binding, from_label: 0, to_label: high, start_xyz: [14,8,8], stop_xyz: [15,9,9],
  });
  change("X start","11");
  expect(button("Save new result")).toBeNull();
  click("Preview correction");
  await screen.findByText("1 voxel");
  click("Save new result");
  await waitFor(() => expect(props.onCorrected).toHaveBeenCalledWith(saved.result_id, saved.revision_hash));
  expect(props.execute).toHaveBeenLastCalledWith("volume_relabel", {
    ...binding, from_label: 0, to_label: high, start_xyz: [11,8,8], stop_xyz: [15,9,9], output_sha256: preview.output_sha256,
  });
  expect(button("Save new result")).toBeNull();
});

it("warns when a box removes every voxel of the selected label and discards the preview on target change", async () => {
  const props = fixture();
  render(<VolumeContactPanel {...props} selectedLabel={high}/>);
  await openPanel();
  click("Correct labels");
  expect(input("From label")).toBe(String(high));
  click("Preview correction");
  await screen.findByText(/This removes label/);
  change("To label","7");
  expect(button("Save new result")).toBeNull();
  expect(screen.queryByText(/This removes label/)).toBeNull();
});

it("rejects bad label IDs, empty or out-of-bounds boxes, fractional indices and an unrelated crosshair", async () => {
  const props = fixture();
  props.getCrosshair.mockReturnValue([5,2,4]);
  render(<VolumeContactPanel {...props}/>);
  await openPanel();
  click("Correct labels");
  click("Use crosshair");
  expect(screen.getByRole("alert").textContent).toMatch(/crosshair/);
  expect(input("X start")).toBe("6");
  for (const [field, invalid, restore] of [
    ["From label", "", "7"], ["To label", "7", "0"], ["To label", "8", "0"],
    ["Y start", "1", "2"], ["X stop", "16", "7"], ["Y stop", "2", "3"], ["Z stop", "4.5", "5"],
  ]) {
    change(field, invalid);
    click("Preview correction");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(button("Save new result")).toBeNull();
    change(field, restore);
  }
  expect(props.execute).toHaveBeenCalledTimes(1);
});

it("ignores an old scan after a revision change and a pending preview after selection changes", async () => {
  const props = fixture();
  const scan = deferred<Measurements>();
  props.execute.mockReturnValueOnce(scan.promise);
  const { rerender } = render(<VolumeContactPanel {...props}/>);
  click("Object contacts");
  const other = { ...payload, result: { ...payload.result, revision_hash: "9".repeat(64) } };
  rerender(<VolumeContactPanel {...props} payload={other}/>);
  await act(async () => scan.resolve(measurements));
  expect(screen.queryByRole("table")).toBeNull();
  rerender(<VolumeContactPanel {...props}/>);
  await openPanel();
  click("Correct labels");
  const check = deferred<typeof preview>();
  props.execute.mockReturnValueOnce(check.promise);
  click("Preview correction");
  rerender(<VolumeContactPanel {...props} selectedLabel={high}/>);
  await act(async () => check.resolve(preview));
  expect(button("Save new result")).toBeNull();
  click("Preview correction");
  await screen.findByText("1 voxel");
  rerender(<VolumeContactPanel {...props}/>);
  expect(button("Save new result")).toBeNull();
});

it("allows a clean retry, names uncalibrated pixel units, paginates objects and distinguishes no neighbours from no matches", async () => {
  const props = fixture();
  const objects = Array.from({ length: 21 }, (_, i) => ({
    label: i + 1, voxels: 1, volume: 1, anchor_xyz: [6 + i % 9, 2 + Math.floor(i / 9), 4],
  }));
  props.execute.mockRejectedValueOnce(new Error("Source unavailable"))
    .mockResolvedValueOnce({ binding, objects, unit: "pixel", contacts: [] });
  render(<VolumeContactPanel {...props} payload={{ ...payload, unit: "pixel", spacing_xyz: [1,1,1] }} onCorrected={undefined}/>);
  click("Object contacts");
  await screen.findByRole("alert");
  click("Retry");
  await screen.findByText("Volume (px³)");
  expect(button("Correct labels")).toBeNull();
  expect(button("Locate object 21")).toBeNull();
  click("Next");
  expect(button("Locate object 21")).toBeTruthy();
  change("Filter by label ID", "7");
  expect(button("Locate object 7")).toBeTruthy();
  click("Contacts");
  expect(screen.getByText("No matching rows.")).toBeTruthy();
  change("Filter by label ID","");
  expect(screen.getByText("No objects share a voxel face.")).toBeTruthy();
});

it("never displays or exports mismatched responses and withholds malformed saves", async () => {
  const props = fixture();
  props.execute.mockResolvedValueOnce({ ...measurements, binding: { ...binding, t: 2 } });
  render(<VolumeContactPanel {...props}/>);
  click("Object contacts");
  await screen.findByRole("alert");
  expect(screen.queryByRole("table")).toBeNull();
  expect(button("Export CSV…")).toBeNull();
  click("Retry");
  await screen.findByRole("table");
  click("Correct labels");
  click("Preview correction");
  await screen.findByText("1 voxel");
  props.execute.mockResolvedValueOnce({ ...saved, label_sha256: binding.label_sha256 });
  click("Save new result");
  await screen.findByRole("alert");
  expect(props.onCorrected).not.toHaveBeenCalled();
  expect(button("Save new result")).toBeNull();
});

it("rejects inconsistent geometry, out-of-order labels, impossible contact normals and stale revisions", () => {
  const pair = measurements.contacts[0], obj = measurements.objects[0];
  for (const data of [
    { unit: "mm" }, { binding: { ...binding, label_sha256: "9".repeat(64) } },
    { objects: [{ ...obj, volume: 0 }] }, { objects: [obj, obj] }, { objects: [{ ...obj, voxels: 320 }] },
    { objects: [{ ...obj, anchor_xyz: [5,2,4] }] }, { contacts: [pair, pair] }, { contacts: [{ ...pair, b: 8 }] },
    { contacts: [{ ...pair, area: NaN }] }, { contacts: [{ ...pair, area: 6.5 }] },
    { contacts: [{ ...pair, anchor_b_xyz: [7,3,4] }] }, { contacts: [{ ...pair, faces_xyz: [0,2,0], area: 3 }] },
  ]) expect(() => checkMeasurements({ ...measurements, ...data }, payload)).toThrow();
  const edit: Edit = { from_label: 7, to_label: 0, start_xyz: [6,2,4], stop_xyz: [7,3,5] };
  for (const bad of [{ output_sha256: binding.label_sha256 }, { changed_voxels: 2 }, { changed_voxels: 0 }]) {
    expect(() => checkPreview({ ...preview, ...bad }, measurements, edit)).toThrow();
  }
  for (const bad of [{ result_id: binding.result_id }, { revision_hash: "0" }, { changed_voxels: 2 }]) {
    expect(() => checkSave({ ...saved, ...bad }, binding, preview)).toThrow();
  }
});

it("outlines a physical correction anchored at the crosshair and binds saving to the preview", async () => {
  const props = fixture();
  const onOutline = vi.fn();
  const edit_sha256 = "6".repeat(64);
  const { unmount } = render(<VolumeContactPanel {...props} onOutline={onOutline}/>);
  await openPanel();
  click("Correct labels");
  click("Sphere");
  expect(input("X center")).toBe("14");
  expect(input("Radius (µm)")).toBe("3");
  change("Radius (µm)", "0");
  expect(onOutline).toHaveBeenLastCalledWith(null);
  click("Preview correction");
  expect(screen.getByRole("alert").textContent).toContain("positive physical radius");
  expect(props.execute).toHaveBeenCalledTimes(1);
  change("Radius (µm)", "1.25");
  const sphere = { center_source_xyz: [14, 8, 8], radius: 1.25, unit: "um" };
  expect(onOutline).toHaveBeenLastCalledWith({ payload, sphere });
  click("Preview correction");
  await screen.findByText(/missing a valid sphere identity/);
  expect(button("Save new result")).toBeNull();
  props.execute.mockResolvedValueOnce({ ...preview, edit_sha256 });
  click("Preview correction");
  await screen.findByRole("button", { name: "Save new result" });
  expect(props.execute).toHaveBeenLastCalledWith("volume_relabel_preview", {
    ...binding, from_label: 7, to_label: 0, ...sphere,
  });
  change("X center", "13");
  expect(button("Save new result")).toBeNull();
  click("Use crosshair");
  expect(input("X center")).toBe("14");
  expect(input("Radius (µm)")).toBe("1.25");
  props.execute.mockResolvedValueOnce({ ...preview, edit_sha256 });
  click("Preview correction");
  await screen.findByRole("button", { name: "Save new result" });
  click("Save new result");
  await waitFor(() => expect(props.onCorrected).toHaveBeenCalledWith(saved.result_id, saved.revision_hash));
  expect(props.execute).toHaveBeenLastCalledWith("volume_relabel", {
    ...binding, from_label: 7, to_label: 0, ...sphere, edit_sha256, output_sha256: preview.output_sha256,
  });
  unmount();
  expect(onOutline).toHaveBeenLastCalledWith(null);
});

it("withdraws the correction outline on collapse, box selection and grid change", async () => {
  const props = fixture();
  const onOutline = vi.fn();
  const { rerender } = render(<VolumeContactPanel {...props} onOutline={onOutline}/>);
  await openPanel();
  click("Correct labels");
  click("Sphere");
  click("Box");
  expect(onOutline).toHaveBeenLastCalledWith(null);
  click("Sphere");
  click("Object contacts");
  expect(onOutline).toHaveBeenLastCalledWith(null);
  click("Object contacts");
  expect(onOutline.mock.lastCall?.[0].sphere.radius).toBe(3);
  rerender(<VolumeContactPanel {...props} onOutline={onOutline} payload={{ ...payload, t: 2 }}/>);
  expect(onOutline).toHaveBeenLastCalledWith(null);
  expect(button("Preview correction")).toBeNull();
});

it("does not offer a physical radius on an uncalibrated grid", async () => {
  const props = fixture();
  props.execute.mockResolvedValueOnce({ ...measurements, unit: "pixel" });
  render(<VolumeContactPanel {...props} payload={{ ...payload, unit: "pixel" }}/>);
  await openPanel();
  click("Correct labels");
  expect(button("Sphere")).toBeNull();
  expect(input("X start")).toBe("6");
});

it("reloads off-crop detail with the draft, never a preview or another revision's controls", async () => {
  const props = fixture(), onCenter = vi.fn();
  const region = { level: 0 as const, source_extent_xyzxyz: [6, 9, 2, 4, 4, 6], artifact_sha256: "a".repeat(64), result_offset_xyz: [0,0,0] };
  const { unmount } = render(<VolumeContactPanel {...props} payload={{ ...payload, region }} onCenter={onCenter} />);
  await openPanel();
  click("Correct labels");
  click("Sphere");
  change("Radius (µm)", "1.25");
  expect(screen.getByText(/outside the loaded labels/)).toBeTruthy();
  props.execute.mockResolvedValueOnce({ ...preview, edit_sha256: "6".repeat(64) });
  click("Preview correction");
  await screen.findByRole("button", { name: "Save new result" });
  click("Go to center");
  expect(onCenter).toHaveBeenCalledWith([14, 8, 8], expect.anything(), true);
  const resume = onCenter.mock.calls[0][1];
  unmount();
  const detail = { ...payload, region: { ...region, source_extent_xyzxyz: [12, 14, 7, 8, 7, 8] } };
  const { rerender } = render(<VolumeContactPanel {...props} payload={detail} resume={resume} onCenter={onCenter} />);
  expect(input("Radius (µm)")).toBe("1.25");
  expect(input("X center")).toBe("14");
  expect(screen.queryByText(/outside the loaded labels/)).toBeNull();
  expect(button("Save new result")).toBeNull();
  click("Go to center");
  expect(onCenter).toHaveBeenLastCalledWith([14, 8, 8], expect.anything(), false);
  rerender(<VolumeContactPanel {...props} payload={{...payload, t: 2}} resume={resume} />);
  expect(button("Object contacts")?.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByLabelText("Radius (µm)")).toBeNull();
});

it("draws one calibrated stroke and binds the previewed path to the new revision", async () => {
  const base = fixture();
  const onBrush = vi.fn<(stroke: StrokeController | null) => void>();
  const controller = () => onBrush.mock.calls.at(-1)?.[0];
  const onShowSlices = vi.fn();
  const edit_sha256 = "6".repeat(64);
  render(<VolumeContactPanel {...base} onBrush={onBrush} onShowSlices={onShowSlices} />);
  await openPanel();
  click("Correct labels"); click("Brush");
  expect(button("Preview correction")?.hasAttribute("disabled")).toBe(true);
  click("Draw on slices");
  expect(onShowSlices).toHaveBeenCalledOnce();
  const first = controller()!;
  expect(first.drawing).toBe(true);
  act(() => first.finish([[6,2,4], [7,2,4]]));
  expect(controller()?.points).toEqual([[6,2,4], [7,2,4]]);
  expect(controller()?.drawing).toBe(false);
  act(() => first.finish([[8,2,4]]));
  expect(controller()?.points).toEqual([[6,2,4], [7,2,4]]);
  base.execute.mockResolvedValueOnce({ ...preview, edit_sha256 });
  click("Preview correction");
  await screen.findByText("Save new result");
  click("Add crosshair point");
  expect(controller()?.points.at(-1)).toEqual([14,8,8]);
  expect(button("Save new result")).toBeNull();
  click("Undo point");
  click("Preview correction");
  await screen.findByText(/missing a valid brush identity/);
  expect(button("Save new result")).toBeNull();
  base.execute.mockResolvedValueOnce({ ...preview, edit_sha256 });
  click("Preview correction");
  await screen.findByText("Save new result");
  click("Save new result");
  await waitFor(() => expect(base.onCorrected).toHaveBeenCalledWith(saved.result_id, saved.revision_hash));
  expect(base.execute).toHaveBeenLastCalledWith("volume_relabel", {
    ...binding, points_source_xyz: [[6,2,4], [7,2,4]], radius: 3, unit: "um", from_label: 7,
    to_label: 0, edit_sha256, output_sha256: preview.output_sha256,
  });
});

it("disarms the brush on navigation, ignores late strokes, and keeps manual points after cancelling a redraw", async () => {
  const base = fixture();
  const onBrush = vi.fn<(stroke: StrokeController | null) => void>();
  const controller = () => onBrush.mock.calls.at(-1)?.[0];
  const props = { ...base, onBrush };
  const tree = render(<VolumeContactPanel {...props} />);
  await openPanel();
  click("Correct labels"); click("Brush"); click("Add crosshair point"); click("Redraw stroke");
  act(() => controller()!.finish(null));
  expect(controller()?.points).toEqual([[14,8,8]]);
  click("Redraw stroke");
  const beforeResize = controller()!;
  change("Radius (µm)", "1.37");
  expect(controller()?.drawing).toBe(false);
  expect(controller()?.radius).toBe(1.37);
  act(() => beforeResize.finish([[6,2,4]]));
  expect(controller()?.points).toEqual([[14,8,8]]);
  click("Redraw stroke");
  const previousSource = controller()!;
  change("From label", "2");
  expect(controller()?.drawing).toBe(false);
  act(() => previousSource.finish([[6,2,4]]));
  expect(controller()?.points).toEqual([[14,8,8]]);
  click("Redraw stroke");
  const old = controller()!;
  tree.rerender(<VolumeContactPanel {...props} slicesVisible={false} />);
  expect(controller()).toBeNull();
  act(() => old.finish([[6,2,4]]));
  tree.rerender(<VolumeContactPanel {...props} />);
  expect(controller()?.points).toEqual([[14,8,8]]);
  expect(controller()?.drawing).toBe(false);
  click("Clear stroke");
  click("Draw on slices");
  const late = controller()!;
  click("Box");
  expect(controller()).toBeNull();
  act(() => late.finish([[6,2,4]]));
  expect(screen.queryByText("Draw on slices")).toBeNull();
  click("Brush");
  expect(controller()?.points).toEqual([]);
  tree.rerender(<VolumeContactPanel {...props} payload={{ ...payload, t: 2 }} />);
  expect(controller()).toBeNull();
});

it("checks every brush vertex in absolute source space and bounds claims by the clipped brush extent", () => {
  const edit: Edit = { from_label: 0, to_label: 7, points_source_xyz: [[6,2,4],[7,2,4]], unit: "um", radius: 0.1 };
  const data = { ...preview, edit_sha256: "d".repeat(64) };
  expect(checkPreview(data, measurements, edit, payload)).toMatchObject({ edit_sha256: data.edit_sha256 });
  for (const points of [[], [[5,2,4]], [[6,2,4],[7,2,9]], [[7.5,2,4]], Array(2049).fill([6,2,4])]) {
    expect(() => checkPreview(data, measurements, { ...edit, points_source_xyz: points as [number, number, number][] }, payload)).toThrow();
  }
  expect(() => checkPreview({ ...data, changed_voxels: 13 }, measurements, edit, payload)).toThrow();
  expect(() => checkPreview(data, measurements, { ...edit, radius: NaN }, payload)).toThrow();
});

it("keeps one live brush draft between the View inspector and the image-only dock", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const onBrush = vi.fn<(stroke: StrokeController | null) => void>();
  const props = { ...fixture(), onBrush };
  const tree = render(<VolumeContactPanel {...props} host={host} />);
  try {
    await openPanel();
    click("Correct labels"); click("Brush"); click("Add crosshair point");
    change("Radius (µm)", "1.37");
    for (const target of [host, null, host]) {
      tree.rerender(<VolumeContactPanel {...props} host={target} />);
      const control = screen.getByRole("button", { name: "Redraw stroke" });
      expect((target ?? tree.container).contains(control)).toBe(true);
      expect((screen.getByLabelText("Radius (µm)") as HTMLInputElement).value).toBe("1.37");
      expect(onBrush.mock.calls.at(-1)?.[0]?.points).toEqual([[14,8,8]]);
    }
    click("Undo point");
    expect(screen.queryByText("Redraw stroke")).toBeNull();
  } finally {
    tree.unmount();
    host.remove();
  }
});
