// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { auditModelStorage } from "./model-storage";

let home: string;
beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loci-store-")));
});
afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });
async function write(name: string, bytes: number) {
  const file = path.join(home, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.alloc(bytes));
  return file;
}

it("counts distinct managed files by checkpoint and shared runtime without disclosing filenames", async () => {
  await write("studies/secret.tiff", 100);
  await write("models/not-a-catalog-entry/research.nd2", 100);
  const model = await write("models/stardist-2d-paper-dsb2018/checkpoint.zip", 15);
  await fs.link(model, path.join(path.dirname(model), "copy.zip"));
  await write("models/stardist-2d-versatile-fluo/first.zip", 12);
  await write("models/stardist-provision-v1/cache/2.0/file", 30);
  await write("model-library-v1/very-private-name/data", 5);
  const result = await auditModelStorage(home);
  expect(result.incomplete).toBe(false);
  expect(result.freeBytes).toBeGreaterThan(0);
  expect(Object.fromEntries(result.items.map(item => [item.id, item.bytes]))).toEqual({
    "stardist-2d-paper-dsb2018": 15, "stardist-2d-versatile-fluo": 12, stardist: 30, library: 5,
  });
  expect(JSON.stringify(result)).not.toMatch(/secret|research|private-name|checkpoint.zip|\.tiff|loci-store-/);
  expect((await fs.stat(model)).nlink).toBe(2);
});

it("distinguishes µSAM microscopy types with identical checkpoint filenames and sizes", async () => {
  const expected: Record<string, number> = {};
  for (const letter of ["t", "b", "l"]) {
    for (const type of ["lm", "em-organelles"]) {
      await write(`models/microsam-vit-${letter}-${type}-v3/vit_${letter}.pt`, 23);
      expected[`micro-sam-vit-${letter}-${type}`] = 23;
    }
  }
  const result = await auditModelStorage(home);
  expect(result.incomplete).toBe(false);
  expect(Object.fromEntries(result.items.map(item => [item.id, item.bytes]))).toEqual(expected);
});

it("groups runtime registration with its runtime even when the other model is absent", async () => {
  await write("models/tapenade-zenodo-14748083/runtime.json", 7);
  const file = await write("models/stardist-provision-v1/python/bin/python3.12", 201);
  if (process.platform !== "win32") {
    await fs.symlink("python3.12", path.join(path.dirname(file), "python3"));
    await fs.symlink(file, path.join(path.dirname(file), "python"));
  }
  expect(await auditModelStorage(home)).toMatchObject({
    incomplete: false, items: [{ id: "stardist", bytes: 208 }],
  });
  await write("models/tapenade-zenodo-14748083/stardist_tapenade_model.zip", 31);
  expect((await auditModelStorage(home)).items).toEqual([
    { id: "stardist", bytes: 208 }, { id: "stardist-tapenade-3d", bytes: 31 },
  ]);
});

it("distinguishes Spotiflow checkpoints from the shared runtime and unfinished downloads", async () => {
  const base = "models/spotiflow-fluo-live-0.6.0/";
  await write(base + "general.zip", 11);
  await write(base + "hybiss.zip", 22);
  await write(base + "synth_complex.zip", 33);
  await write(base + "runtime.json", 5);
  await write(base + "fluo_live.zip.partial", 9);
  await write(base + "tmp/fluo_live.zip", 1);
  await write("models/spotiflow-provision-v1/lib/file", 100);
  const result = await auditModelStorage(home);
  expect(result.incomplete).toBe(false);
  expect(Object.fromEntries(result.items.map(item => [item.id, item.bytes]))).toEqual({
    "spotiflow-general": 11, "spotiflow-hybiss": 22, "spotiflow-synth-complex": 33, spotiflow: 115,
  });
});

it("does not descend into linked ancestors, nested links or unbounded trees", async () => {
  const other = path.dirname(await write("private/stardist-2d-paper-dsb2018/source", 80));
  const link = process.platform === "win32" ? "junction" : "dir";
  await fs.symlink(path.dirname(other), path.join(home, "models"), link);
  const owned = path.dirname(await write("components-v1/local", 10));
  await fs.symlink(other, path.join(owned, "elsewhere"), link);
  await write("components-v1/" + "x/".repeat(34) + "file", 100);
  const result = await auditModelStorage(home);
  expect(result).toMatchObject({ incomplete: true, items: [{ id: "compute", bytes: 10 }] });
  expect((await fs.stat(path.join(other, "source"))).size).toBe(80);
});
