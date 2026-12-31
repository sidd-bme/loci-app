// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { focusChannels, type MolecularWindowApi, type SavedComparison, type TissueField,
  type TissueSection } from "../shared/molecular";
import { bytes, describeZDistribution, encodeMask, paint, position, pointIndex } from "./boundary";
import { BoundaryWorkspace } from "./BoundaryWorkspace";
import { MolecularWorkspace } from "./MolecularWorkspace";

const center = "aaaaaaaa-1", neighbour = "bbbbbbbb-1", partial = "cccccccc-1";
const n = 208;
const base = new Uint8Array(n*n);
for (let y=94; y<116; ++y) {
  base.fill(1,n*y+92,n*y+104);
  base.fill(2,n*y+106,n*y+114);
  base.fill(3,n*y+185,n*(y+1));
}
const field: TissueField = {
  kind: "field", center, size: n, x: 300, y: 400, width: 600, height: 900, version: "xenium-3.0.0.15",
  sha256: "a".repeat(64), field_sha256: "b".repeat(64), pixel_size: 0.25, pixels_per_um: 4,
  mask: encodeMask(base), stains: Object.fromEntries(focusChannels.map(name =>
    [name,btoa("\0".repeat(2*n*n))])) as TissueField["stains"],
  cells: [
    { id: center, label: 17, area_px: 264, complete: true, counts: [] },
    { id: neighbour, label: 20, area_px: 176, complete: true, counts: [[0,1]] },
    { id: partial, label: 24, area_px: 800, complete: false },
  ],
  features: [{ id: "gene", label: "Gad1", kind: "Gene Expression" }],
  molecules: [["123",0,1,101.625,126.125,2.5,20],["456",0,-1,101.125,126.125,2,19.99]],
};
const section: TissueSection = { ...field, kind: "section", token: "disk", name: "brain.zip",
  centers: [[center,404,504],[partial,510,503]],
  overview: { width: n, height: n, data: field.mask, factor: 1 } };
const totals = { genes: 1, other: 0, assigned: 1, unassigned: 0, below_q20: 1 };
const comparison = {
  result_sha256: "d".repeat(64),
  result: {
    before: totals, after: totals, changed_pixels: 29,
    cells: [{ cell: center, before: { genes: 0, other: 0, area_px: 264 },
      after: { genes: 1, other: 0, area_px: 293 }, features: [{ feature: "gene", before: 0, after: 1 }] },
    { cell: neighbour, before: { genes: 1, other: 0, area_px: 176 },
      after: { genes: 0, other: 0, area_px: 165 }, features: [{ feature: "gene", before: 1, after: 0 }] }],
    changes: [
      { transcript: "123", quality: 20, feature: "gene", before: neighbour, after: center },
      { transcript: "456", quality: 19.99, feature: "gene", before: null, after: center },
    ],
  },
};
const receipt = { created_at: "2026-12-24T00:00:00Z", name: "My study", content_sha256: "e".repeat(64),
  sha256: "f".repeat(64) };
const study = { project_id: "c".repeat(32), title: receipt.name, items: [{ ...receipt, target: center }] };
const buildApi = () => ({
  openField: vi.fn().mockResolvedValue(field), setDraft: vi.fn().mockResolvedValue(undefined),
  confirmLeave: vi.fn().mockResolvedValue(false), compareBoundary: vi.fn().mockResolvedValue(comparison),
  retain: vi.fn().mockResolvedValue(receipt), saveComparison: vi.fn().mockResolvedValue(null),
  grantCounts: vi.fn().mockResolvedValue(null), exportComparison: vi.fn().mockResolvedValue(receipt),
  verifyOriginal: vi.fn().mockResolvedValue(true), onFind: vi.fn(), onDetached: vi.fn(), onSectionRead: vi.fn(),
  comparisons: vi.fn().mockResolvedValue(study), fromStudy: vi.fn(), choose: vi.fn(),
});
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button",{ name }));
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("paints along the native grid, protects neighbours and restores the exact original owner", () => {
  const mask = base.slice();
  const at = pointIndex(n,position(field,field.molecules[0]));
  expect(at).toBe(104*n+106);
  expect(paint(field,base,mask,1,"Add",1,false,[103,104],[112,104])).toContain("Neighbour");
  expect(mask[at]).toBe(2);
  expect(mask[104*n+105]).toBe(1);
  paint(field,base,mask,1,"Add",1,true,[106,104],[112,104]);
  expect(mask[at]).toBe(1);
  paint(field,base,mask,1,"Erase",1,true,[106,104],[112,104]);
  expect(mask[at]).toBe(2);
  expect(paint(field,base,mask,1,"Add",1,true,[187,104],[190,104])).toContain("Partial");
  expect(paint(field,base,mask,1,"Add",1,true,[0,104],[1,104])).toContain("protected");
  expect(mask[104*n]).toBe(0);
  paint(field,base,mask,1,"Restore",4,true,[1,104],[195,104]);
  expect(encodeMask(mask)).toBe(field.mask);
});

it("edits with the keyboard, reports excluded movements, and invalidates a preview on undo", async () => {
  const api = buildApi(), onRetained = vi.fn().mockResolvedValue(study), openSaved = vi.fn();
  render(<BoundaryWorkspace data={section} api={api as unknown as MolecularWindowApi} paused={false}
    onBusy={vi.fn()} study={study} onRetained={onRetained} openSaved={openSaved}/>);
  fireEvent.change(screen.getByLabelText("Find cell ID"), { target: { value: "nonexistent" } });
  expect(screen.queryByText("Open field")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Find cell ID"), { target: { value: center } });
  click("Open field");
  const chooser = await screen.findByLabelText("Selected cell");
  expect(api.openField).toHaveBeenCalledWith("disk",center);
  fireEvent.change(chooser,{target: {value: "3"}});
  expect(screen.queryByText("Add")).toBeNull();
  expect(screen.getByText(/Partial cell/)).toBeVisible();
  fireEvent.change(chooser,{target: {value: "1"}});
  click("Zoom in");
  click("Add");
  const canvas = screen.getByLabelText(/DAPI field/);
  fireEvent.keyDown(canvas,{key:"Escape"});
  fireEvent.keyDown(canvas,{key:" "});
  fireEvent.keyDown(canvas,{key:" ",repeat:true});
  expect(screen.getByRole("button",{ name:"Undo stroke" })).toBeDisabled();
  fireEvent.keyDown(canvas,{key:"ArrowRight"});
  fireEvent.keyDown(canvas,{key:"ArrowLeft"});
  fireEvent.keyDown(canvas,{key:" "});
  expect(screen.getByText(/Neighbour protected/)).toBeVisible();
  click("Undo stroke");
  fireEvent.click(screen.getByLabelText(/Allow transfers/));
  fireEvent.keyDown(canvas,{key:" "});
  expect(api.setDraft).toHaveBeenLastCalledWith("disk",true);
  click("Section");
  expect(api.confirmLeave).toHaveBeenCalledOnce();
  click("Compare counts");
  const note = await screen.findByLabelText("Comparison note");
  const edit = api.compareBoundary.mock.calls[0][0].edit;
  expect(edit.allow_transfer).toBe(true);
  expect(edit.focus_channel).toBe("DAPI");
  expect(bytes(edit.mask)[104*n+106]).toBe(1);
  expect(screen.getByText("1 at Q ≥ 20, 1 excluded")).toBeVisible();
  expect(screen.getByText(/1 transferred between/)).toBeInTheDocument();
  click(neighbour);
  expect(screen.getByRole("heading",{name:neighbour})).toBeVisible();
  expect(screen.getByText("1 → 0")).toBeVisible();
  expect(screen.queryByText("Add")).toBeNull();
  click(/Return to .* to edit/);
  expect(screen.getByText("0 → 1")).toBeVisible();
  expect(screen.getByText("Add")).toBeEnabled();
  click("Original");
  expect(screen.getByRole("button",{name:"Original"})).toHaveAttribute("aria-pressed","true");
  click("Proposed");
  click("Detections (2)");
  click(/456/);
  expect(screen.getByText(/excluded from counts/)).toBeVisible();
  fireEvent.change(note, { target: { value: "Check edge" } });
  click("Undo stroke");
  expect(screen.queryByText("Save in study")).toBeNull();
  expect(screen.getByText("Check edge")).toBeInTheDocument();
  click("Redo stroke");
  click("Compare counts");
  await screen.findByText("Save in study");
  click("Save in study");
  await screen.findByText("Open saved comparison");
  expect(api.retain).toHaveBeenCalledWith({ token: "disk", field_sha256: field.field_sha256,
    result_sha256: comparison.result_sha256, note: "Check edge" });
  expect(api.setDraft).toHaveBeenLastCalledWith("disk",false);
  expect(onRetained).toHaveBeenCalledOnce();
  api.exportComparison.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...receipt, name: "Field counts.json" });
  click("Export JSON…");
  await waitFor(() => expect(api.exportComparison).toHaveBeenCalledWith("disk"));
  expect(screen.queryByText(/Exported/)).toBeNull();
  expect(screen.getByText(/Saved in My study/)).toBeVisible();
  expect(openSaved).not.toHaveBeenCalled();
  click("Export JSON…");
  await screen.findByText("Exported Field counts.json");
  expect(api.retain).toHaveBeenCalledOnce();
  expect(api.saveComparison).not.toHaveBeenCalled();
  expect(api.setDraft).toHaveBeenLastCalledWith("disk", false);
  click("Open saved comparison");
  expect(openSaved).toHaveBeenCalledWith(receipt.content_sha256);
  fireEvent.change(screen.getByLabelText("Comparison note"), { target: { value: "A second note" } });
  expect(screen.queryByText("Export JSON…")).toBeNull();
  expect(screen.queryByText(/Exported/)).toBeNull();
  expect(screen.getByText("Save in study")).toBeVisible();
});

it("offers saved study fields before a picker and opens a read-only proposal with explicit actions", async () => {
  const api = buildApi();
  const mask = base.slice();
  paint(field,base,mask,1,"Add",4,true,[104,104],[104,104]);
  const saved: SavedComparison = { ...receipt, kind: "comparison", token: "stored", study_id: study.project_id,
    source: field, result: comparison.result, note: "Check edge",
    edit: { target: center, feature: "gene", focus_channel: "18S", mask: encodeMask(mask), allow_transfer: true },
    software: { engine_version: "1", python_version: "3", kind: "source", sha256: field.sha256 } };
  api.fromStudy.mockResolvedValue(saved);
  render(<MolecularWorkspace api={api as unknown as MolecularWindowApi}/>);
  fireEvent.click(await screen.findByText(center));
  await screen.findByText("Check edge");
  expect(api.choose).not.toHaveBeenCalled();
  expect(api.fromStudy).toHaveBeenCalledWith(receipt.content_sha256);
  expect(screen.getByLabelText("Focus channel")).toHaveValue("18S");
  fireEvent.change(screen.getByLabelText("Focus channel"), { target: { value: "DAPI" } });
  expect(screen.getByText("Compared with Gad1 on 18S")).toBeVisible();
  expect(screen.queryByText("Add")).toBeNull();
  expect(api.grantCounts).not.toHaveBeenCalled();
  click("Verify with original ZIP…");
  await screen.findByText(/Original section and field verified/);
  click("Export JSON…");
  await screen.findByText(/Exported/);
  fireEvent.click(screen.getByText("Assistant access"));
  click("Create private access…");
  await waitFor(() => expect(api.grantCounts).toHaveBeenCalledWith("stored"));
  expect(api.retain).not.toHaveBeenCalled();
});

it("describes Z-depth separation, overlap, missingness, and constant Z with exact Q20 count conservation", () => {
  const make = (changedZs: Array<number | null>, retainedZs: Array<number | null>) => {
    const molecules: TissueField["molecules"] = [];
    const changes: SavedComparison["result"]["changes"] = [];
    let id = 1;
    for (const z of changedZs) {
      molecules.push([String(id), 0, -1, 10, 10, z as number, 30]);
      changes.push({ transcript: String(id), feature: "Gad1", quality: 30, before: null, after: center });
      id++;
    }
    for (const z of retainedZs) {
      molecules.push([String(id), 0, 0, 5, 5, z as number, 30]);
      id++;
    }
    const f: TissueField = { ...field, molecules };
    const r = { cells: [{ cell: center }], changes } as SavedComparison["result"];
    return describeZDistribution(f, r);
  };
  const sep = make([14, 14.5, 15, 15.5, 16, 16.5], [1.5, 2, 2.2, 2.5, 2.8, 3]);
  expect(sep.status).toBe("compared");
  expect(sep.zDiscordanceFlagged).toBe(true);
  expect(sep.cliffsDelta).toBe(1);
  expect(sep.rangeOverlap).toBe(false);
  expect(sep.changedQ20Count + sep.retainedQ20Count).toBe(sep.affectedQ20Total);

  const ov = make([2, 2.5, 3, 3.5, 4, 4.5], [2.1, 2.4, 3.1, 3.4, 3.9, 4.4]);
  expect(ov.status).toBe("compared");
  expect(ov.rangeOverlap).toBe(true);
  expect(ov.zDiscordanceFlagged).toBe(false);

  const miss = make([Number.NaN, null, 5, 5.5], [2, 2.5, 3, 3.5, 4]);
  expect(miss.status).toBe("insufficient-data");
  expect(miss.changed.missingZCount).toBe(2);
  expect(miss.zDiscordanceFlagged).toBe(false);

  const flat = make([5, 5, 5, 5, 5], [5, 5, 5, 5, 5]);
  expect(flat.status).toBe("constant-z");
  expect(flat.cliffsDelta).toBe(0);
});
