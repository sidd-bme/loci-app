import path from "node:path";
import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";
import { focusChannels, type TissueField } from "../shared/molecular";
import { MolecularReader } from "./molecular-reader";
import type { EngineWorkerClient } from "./worker-client";

const dialogs = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn() }));
vi.mock("electron", () => ({ dialog: dialogs }));
const name = "aaaaaaaa-1", file = path.resolve("private","brain.zip"), owner = {} as BrowserWindow;
const geometry = { width: 208, height: 208, version: "xenium-3.0.0.15", sha256: "c".repeat(64),
  pixel_size: 0.25, pixels_per_um: 4 };
const mask = Buffer.alloc(208*208).toString("base64");
const section = { ...geometry, kind: "section", centers: [[name,104,104]], path: file,
  overview: { width: 208, height: 208, factor: 1, data: mask } };
const field_sha256 = "d".repeat(64);
const raw = { ...geometry, kind: "field", x: 0, y: 0, size: 208, center: name, path: file,
  cells: [{ id: name, label: 2, area_px: 321, complete: true, counts: [[0,1]], path: file }],
  features: [{ id: "f", label: "Gene", kind: "Gene Expression", path: file }],
  mask, stains: Object.fromEntries(focusChannels.map(k => [k,Buffer.alloc(208*208*2).toString("base64")])),
  molecules: [["123",0,0,26,26,0,30]], field_sha256 };
const edit = { target: name, mask, feature: "f", focus_channel: "18S", allow_transfer: false };
const totals = { assigned: 1, unassigned: 0, genes: 1, other: 0, below_q20: 0 };
const result_sha256 = "f".repeat(64);
const result = { before: totals, after: totals, changed_pixels: 2, changes: [],
  cells: [{ cell: name, before: { genes: 1, other: 0, area_px: 321 },
    after: { genes: 1, other: 0, area_px: 323 }, features: [] }] };
const receipt = { created_at: "2026-12-24T12:13:50+00:00", sha256: "b".repeat(64), content_sha256: "9".repeat(64) };

async function open() {
  const reader = new MolecularReader();
  const request = vi.fn().mockResolvedValueOnce(section);
  const worker = { request } as unknown as EngineWorkerClient;
  dialogs.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
  const data = await reader.open(worker);
  expect(JSON.stringify(data)).not.toContain("private");
  return { reader, request, worker, session: reader.boundary!, token: data!.token };
}

describe("Boundary session", () => {
  it("binds reads to exact section and field grants, exposes only bounded field data", async () => {
    const { worker, request, session, token } = await open();
    await expect(session.open(worker,"wrong",name)).rejects.toThrow();
    await expect(session.open(worker,token,"other")).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    for (const change of [{ center: "wrong" }, { sha256: "b".repeat(64) }, { mask: "" },
      { molecules: [[1,0,0,0,1,1,25]] }, { stains: {} }, { x: 208 }]) {
      request.mockResolvedValueOnce({ ...raw, ...change });
      await expect(session.open(worker,token,name)).rejects.toThrow();
    }
    request.mockResolvedValueOnce(raw);
    const field: TissueField = await session.open(worker,token,name);
    expect(field.center).toBe(name);
    expect(JSON.stringify(field)).not.toContain("private");
    for (const change of [{ token: "expired" }, { path: file }, { field_sha256: "b".repeat(64) },
      { edit: { ...edit, target: "bad" } }, { edit: { ...edit, path: file } }]) {
      await expect(session.compare(worker,{ token,field_sha256,edit,...change })).rejects.toThrow();
    }
    request.mockResolvedValueOnce({ result_sha256, result: { ...result, path: file } });
    await expect(session.compare(worker,{ token,field_sha256,edit })).rejects.toThrow();
  });

  it("saves only the last inspected proposal to a native destination and rechecks a pending picker", async () => {
    const { worker, request, session, reader, token } = await open();
    const current = () => reader.boundary === session;
    const save = { token, field_sha256, result_sha256, note: "Test" };
    const destination = path.resolve("private","comparison.json");
    request.mockResolvedValueOnce(raw);
    await session.open(worker,token,name);
    await expect(session.save(worker,owner,save,current)).rejects.toThrow();
    request.mockResolvedValueOnce({ result_sha256, result });
    await session.compare(worker,{ token, field_sha256, edit });
    for (const change of [{ destination }, { token: "other" }, { result_sha256: "a".repeat(64) }, { edit }]) {
      await expect(session.save(worker,owner,{ ...save, ...change },current)).rejects.toThrow();
    }
    expect(dialogs.showSaveDialog).not.toHaveBeenCalled();
    dialogs.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    expect(await session.save(worker,owner,save,current)).toBeNull();
    dialogs.showSaveDialog.mockResolvedValueOnce({ filePath: destination });
    request.mockResolvedValueOnce({ ...receipt, path: destination });
    expect(await session.save(worker,owner,save,current)).toEqual({ ...receipt, name: "comparison.json" });
    expect(request).toHaveBeenLastCalledWith("research_xenium_save",{
      action: "save", path: file, sha256: geometry.sha256, center: name, edit, destination, field_sha256,
      result_sha256, note: "Test",
    },0);
    dialogs.showSaveDialog.mockResolvedValueOnce({ filePath: destination });
    const pending = session.save(worker,owner,save,current);
    reader.clear();
    await expect(pending).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("limits a reopened file to a native original match and no edit or save access", async () => {
    const reader = new MolecularReader();
    const request = vi.fn().mockResolvedValueOnce({ kind: "comparison", sha256: receipt.sha256,
      document: { ...receipt, edit, result, note: "", source: raw, source_field_sha256: field_sha256,
        software: { sha256: "2".repeat(64), kind: "source-modules-sha256", engine_version: "1", python_version: "3" } } });
    const worker = { request } as unknown as EngineWorkerClient;
    dialogs.showOpenDialog.mockResolvedValueOnce({ filePaths: [path.resolve("private","saved.json")] });
    const data = await reader.open(worker);
    expect(JSON.stringify(data)).not.toContain("private");
    const { token } = data!;
    const session=reader.boundary!;
    await expect(session.open(worker,token,name)).rejects.toThrow();
    await expect(session.compare(worker,{token,field_sha256,edit})).rejects.toThrow();
    await expect(session.verify(worker,owner,"wrong",()=>true)).rejects.toThrow();
    dialogs.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    request.mockResolvedValueOnce({ field_sha256 });
    expect(await session.verify(worker,owner,token,()=>true)).toBe(true);
    expect(request).toHaveBeenLastCalledWith("research_xenium_field",
      { action:"verify",path:file,sha256:geometry.sha256,center:name,field_sha256 },0);
  });
});

it("retains a pinned preview, binds an indexed document and discloses no paths on export or grant", async () => {
  const { worker, request, session, reader, token } = await open();
  const project = path.resolve("private", "cells.loci-study");
  const { content_sha256, created_at } = receipt;
  const catalog = { project_id: "a".repeat(32), title: "Mouse brain",
    items: [{ content_sha256, target: name, created_at }] };
  const stored = { kind: "comparison", sha256: receipt.sha256,
    document: { ...receipt, edit, result, note: "Test", source: raw, source_field_sha256: field_sha256,
      software: { sha256: "2".repeat(64), kind: "source-modules-sha256", engine_version: "1", python_version: "3" } } };
  const current = () => reader.boundary === session;
  request.mockResolvedValueOnce(raw).mockResolvedValueOnce({ result_sha256, result }).mockResolvedValueOnce(receipt);
  await session.open(worker,token,name);
  await session.compare(worker,{ token, field_sha256, edit });
  const save = { token, field_sha256, result_sha256, note: "Test" };
  expect(await session.save(worker,owner,save,current,{ project, catalog })).toEqual({ ...receipt, name: catalog.title });
  expect(request).toHaveBeenLastCalledWith("research_boundary_save", {
    action: "save", path: file, sha256: geometry.sha256, center: name, edit,
    project, destination: catalog.project_id, field_sha256, result_sha256, note: "Test",
  },0);
  const retained = (updated = catalog) => session.exportComparison(worker,owner,token,current,project,updated);
  await expect(retained({ ...catalog, items: [] })).rejects.toThrow();
  await expect(retained({ ...catalog, project_id: "9".repeat(32) })).rejects.toThrow();
  await expect(retained({ ...catalog, items: [{ ...catalog.items[0], target: "different" }] })).rejects.toThrow();
  await expect(session.exportComparison(worker,owner,token,current,project,
    { ...catalog, items: [{ ...catalog.items[0], kind: "region" }] })).rejects.toThrow();
  await expect(session.grantCounts(worker,owner,token,current,project,catalog)).rejects.toThrow();
  dialogs.showSaveDialog.mockResolvedValueOnce({ canceled: true });
  expect(await retained()).toBeNull();
  const direct = path.resolve("private", "direct.json");
  dialogs.showSaveDialog.mockResolvedValueOnce({ filePath: direct });
  request.mockResolvedValueOnce({ ...receipt, private: project });
  expect(await retained()).toEqual({ ...receipt, name: "direct.json" });
  expect(request).toHaveBeenLastCalledWith("research_boundary_export",
    { project, project_id: catalog.project_id, content_sha256, destination: direct }, 0);
  dialogs.showSaveDialog.mockResolvedValueOnce({ filePath: direct });
  request.mockResolvedValueOnce({ ...receipt, sha256: "9".repeat(64) });
  await expect(retained()).rejects.toThrow();
  request.mockResolvedValueOnce({ result_sha256, result });
  await session.compare(worker, { token, field_sha256, edit });
  await expect(retained()).rejects.toThrow();
  await expect(reader.openStored(worker,project,catalog,"0".repeat(64))).rejects.toThrow();
  request.mockResolvedValueOnce({ ...stored, document: { ...stored.document, content_sha256: "1".repeat(64) } });
  await expect(reader.openStored(worker,project,catalog,content_sha256)).rejects.toThrow();
  expect(reader.boundary).toBe(session);
  request.mockResolvedValueOnce(stored);
  const opened = await reader.openStored(worker,project,catalog,content_sha256);
  expect(opened.study_id).toBe(catalog.project_id);
  expect(JSON.stringify(opened)).not.toContain("private");
  const bound = reader.boundary!;
  const active = () => reader.boundary === bound;
  const binding = { project, project_id: catalog.project_id, content_sha256 };
  await expect(bound.exportComparison(worker,owner,token,active,project,catalog)).rejects.toThrow();
  await expect(bound.grantCounts(worker,owner,opened.token,active,project,
    { ...catalog, project_id: "9".repeat(32) })).rejects.toThrow();
  expect(dialogs.showMessageBox).not.toHaveBeenCalled();
  dialogs.showMessageBox.mockResolvedValueOnce({ response: 0 });
  expect(await bound.grantCounts(worker,owner,opened.token,active,project,catalog)).toBeNull();
  const destination = path.resolve("private","field.json");
  dialogs.showSaveDialog.mockResolvedValueOnce({ filePath: destination });
  request.mockResolvedValueOnce({ ...receipt, private: project });
  expect(await bound.exportComparison(worker,owner,opened.token,active,project,catalog))
    .toEqual({ ...receipt, name: "field.json" });
  expect(request).toHaveBeenLastCalledWith("research_boundary_export", { ...binding, destination },0);
  const bundle = path.resolve("private","access");
  const policy_sha256 = "3".repeat(64);
  dialogs.showMessageBox.mockResolvedValueOnce({ response: 1 });
  dialogs.showSaveDialog.mockResolvedValueOnce({ filePath: bundle });
  request.mockResolvedValueOnce({ schema: "loci.agent-policy/v11", policy_sha256, boundary_sha256: content_sha256, path: bundle });
  const start = Date.now();
  const grant = await bound.grantCounts(worker,owner,opened.token,active,project,catalog);
  expect(grant).toEqual({ name: "access", policy_sha256, expires_at: expect.any(String) });
  expect(Date.parse(grant!.expires_at)).toBeGreaterThanOrEqual(start+3600000);
  expect(Date.parse(grant!.expires_at)).toBeLessThanOrEqual(Date.now()+3600000);
  expect(request).toHaveBeenLastCalledWith("research_boundary_access",
    { ...binding, destination: bundle, expires_at: grant!.expires_at },0);
});
