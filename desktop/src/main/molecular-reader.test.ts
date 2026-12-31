import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { EngineWorkerClient } from "./worker-client";
import { MolecularReader } from "./molecular-reader";

const picker = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ dialog: { showOpenDialog: picker } }));
const sha256 = "f".repeat(64);
const id = "gene1";
const header = {
  sha256, features: [{ id, label: "Mbp" }], raw_features: [{ id: "raw-only", label: "Mbp" }],
  observations: [{ id: "o", sample: null, barcode: "b", library: null, section: null }],
  matrices: ["X", "raw/X"], embeddings: {},
};
const file = path.resolve("private", "section.h5ad");

async function open() {
  const reader = new MolecularReader();
  const request = vi.fn().mockResolvedValueOnce({ ...header, path: file });
  const worker = { request } as unknown as EngineWorkerClient;
  picker.mockResolvedValueOnce({ filePaths: [file] });
  const result = (await reader.open(worker))!;
  const selection = { token: result.token, feature: id, matrix: "X" };
  return { reader, worker, result, request, selection };
}

describe("Molecular file grants", () => {
  it("keeps the path in main and binds the grant to one source and matrix axis", async () => {
    const { reader, worker, result, request, selection } = await open();
    expect(result.name).toEqual("section.h5ad");
    expect(JSON.stringify(result)).not.toContain("private");
    for (const edit of [{ token: "forged" }, { matrix: "raw/X" }, { path: file }, { feature: "Mbp" }]) {
      await expect(reader.marker(worker, { ...selection, ...edit })).rejects.toThrow();
    }
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({ sha256, matrix: "X", feature: id, values: [0] });
    expect(await reader.marker(worker, selection)).toEqual([0]);
    expect(request).toHaveBeenLastCalledWith("research_anndata_marker", { path: file, sha256, matrix: "X", feature: id }, 0);
    reader.close(selection.token);
    await expect(reader.marker(worker, selection)).rejects.toThrow(/Reopen/);
  });
  it("drops a stale hash, non-finite values and late results after a study switch", async () => {
    const { reader, worker, request, selection } = await open();
    const result = { sha256, matrix: "X", feature: id, values: [3] };
    for (const change of [{ sha256: "a".repeat(64) }, { values: [NaN] }, { values: [] }]) {
      request.mockResolvedValueOnce({ ...result, ...change });
      await expect(reader.marker(worker, selection)).rejects.toThrow(/changed/);
    }
    request.mockResolvedValueOnce(result);
    const pending = reader.marker(worker, selection);
    reader.clear();
    await expect(pending).rejects.toThrow(/changed/);
  });
  it("rejects a cell count that disagrees with the supplied Q20 assignments", async () => {
    picker.mockResolvedValueOnce({ filePaths: [path.resolve("example.zip")] });
    const request = vi.fn().mockResolvedValue({
      sha256, version: "xenium-3.0.0.15", pixel_size: 0.25, pixels_per_um: 4,
      cells: [{ x: 0, y: 0, width: 20, height: 20, png: "iVBORw==", id: "c", edge: false, clipped: false }],
      features: [{ id, label: "Mbp", kind: "Gene Expression", counts: [[0, 1]] }],
      molecules: [["t", 0, 0, 1, 1, 1, 19]],
    });
    await expect(new MolecularReader().open({ request } as unknown as EngineWorkerClient)).rejects.toThrow(/do not match/);
  });
});

it("limits a study spot lookup to an AnnData file and preserves the previous file on cancel", async () => {
  const { reader, worker, request, selection } = await open();
  picker.mockResolvedValueOnce({ canceled: true });
  await expect(reader.open(worker, true)).resolves.toBeNull();
  expect(picker).toHaveBeenLastCalledWith(expect.objectContaining({
    filters: [{ name: "AnnData", extensions: ["h5ad"] }],
  }));
  picker.mockResolvedValueOnce({ filePaths: [path.resolve("unrelated.zip")] });
  await expect(reader.open(worker, true)).rejects.toThrow(/AnnData/);
  expect(request).toHaveBeenCalledOnce();
  request.mockResolvedValueOnce({ sha256, feature: id, matrix: "X", values: [0] });
  await expect(reader.marker(worker, selection)).resolves.toEqual([0]);
});
