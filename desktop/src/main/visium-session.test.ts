import path from "node:path";
import { expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import type { EngineWorkerClient } from "./worker-client";
import type { HdArea } from "../shared/molecular";
import { MolecularReader } from "./molecular-reader";
import { comparisonCatalog } from "./boundary-session";
import { checkArea } from "./visium-session";

const menu = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }));
vi.mock("electron", () => ({ dialog: menu }));
const sha256 = "b".repeat(64), content_sha256 = "a".repeat(64);
const feature = { id: "g", label: "Gene" };
const source = { width: 8, height: 8, pitch_um: 2 as const, sha256, panel: "Panel", version: "spaceranger-3.0.0",
  to_microscope: [[1,0,0],[0,1,0],[0,0,1]] };
const region = { x: 0, y: 0, width: 8, height: 8 };
const blank = (n: number) => Buffer.alloc(n).toString("base64").replaceAll("/", "_").replaceAll("+", "-");
const area: HdArea = {
  content_sha256, feature, source, region, frame: region, schema: "loci.hd-region/v1",
  method: "native-grid/sum-then-mask/half-open-clipped-center/v1", image: blank(64),
  software: { kind: "source-modules-sha256", sha256, engine_version: "1", python_version: "3" },
  levels: ([2, 8, 16] as const).map(bin_um => {
    const n = (16 / bin_um) ** 2;
    return { bin_um, positive: null, umi: null, bins: 0, excluded: n, gained: 0, lost: 0, off_mask: 0,
      counts: blank(n*4), tissue: blank(n) };
  }),
};
const file = path.resolve("private", "feature_slice.h5");
const owner = {} as BrowserWindow;

it("limits desktop measurements to exact features from the original native grant", async () => {
  const reader = new MolecularReader();
  menu.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
  const request = vi.fn().mockResolvedValueOnce({ kind: "visium", source, features: [feature], overview: "iVBORw==", path: file });
  const worker = { request } as unknown as EngineWorkerClient;
  const data = (await reader.open(worker))!;
  expect(JSON.stringify(data)).not.toContain("private");
  const query = { token: data.token, feature: feature.id, region, overview: true };
  const session = reader.visium!;
  for (const bad of [{ token: "bad" }, { feature: "Gene" }, { path: file }, { region: { ...region, x: -1 } },
    { region: { ...region, label: "1" } }, { region: { ...region, y: 0.5 } }])
    await expect(session.measure(worker, { ...query, ...bad })).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce({ area, overview: blank(4), private: file });
  const result = await session.measure(worker, query);
  expect(result).toEqual({ area, overview: blank(4) });
  expect(request).toHaveBeenLastCalledWith("research_visium_measure", {
    input: { path: file, sha256, region, feature: feature.id }, overview: true,
  }, 0);
  const save = (hash: string) => session.act(worker, owner, () => session === reader.visium, data.token, "csv", hash);
  await expect(save(sha256)).rejects.toThrow();
  expect(menu.showSaveDialog).not.toHaveBeenCalled();
  menu.showSaveDialog.mockImplementationOnce(async () => { reader.clear(); return { filePath: path.resolve("area.csv") }; });
  await expect(save(content_sha256)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});

it("rejects shape, accounting and identity defects and protects every unexposed field", () => {
  checkArea(area);
  for (const update of [{ gained: 1 }, { umi: 0 }, { tissue: blank(2) }, { path: file }, { bin_um: 2 }]) {
    const levels = structuredClone(area.levels);
    Object.assign(levels[2], update);
    expect(() => checkArea({ ...area, levels })).toThrow();
  }
  expect(() => checkArea({ ...area, frame: { ...area.frame, width: 7 } })).toThrow();
  expect(() => checkArea({ ...area, source: { ...source, panel: file } })).toThrow();
});

it("recognizes the root metadata file and binds a retained region to its own study", async () => {
  const root = path.resolve("portable.zarr");
  menu.showOpenDialog.mockResolvedValueOnce({ filePaths: [path.join(root, "zarr.json")] });
  const reader = new MolecularReader();
  const request = vi.fn().mockResolvedValue({ kind: "region", area });
  const worker = { request } as unknown as EngineWorkerClient;
  expect((await reader.open(worker))?.kind).toBe("region");
  expect(request).toHaveBeenLastCalledWith("research_visium_inspect", { path: root }, 0);
  const catalog = comparisonCatalog({ project_id: "a".repeat(32), title: "Tissue",
    items: [{ kind: "region", content_sha256, target: feature.label, created_at: "2026-12-24T13:00:00+00:00" }] });
  const doc = await reader.openStored(worker, "private-study", catalog, content_sha256);
  expect(doc.study_id).toBe(catalog.project_id);
  expect(reader.boundary).toBeUndefined();
  await expect(reader.visium!.act(worker, owner, () => true, doc.token, "export", content_sha256,
    "different", { ...catalog, project_id: "f".repeat(32) })).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});
