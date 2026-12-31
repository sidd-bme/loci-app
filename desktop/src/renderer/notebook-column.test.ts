import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import { linkNotebookColumn, notebookTemplate, readNotebookTarget, supportsNotebook, type NotebookTarget } from "./notebook-column";

const mask = "1".repeat(64);
const result: ResearchResult = {
  schema: "loci.research-result/v1", source_id: "a".repeat(32), source_sha256: "b".repeat(64),
  id: "c".repeat(32), revision_hash: "d".repeat(64), created_at: "2026-12-28", kind: "segmentation", object_count: 3,
  arrays: { labels: { dtype: "uint32", shape: [45, 120], sha256: "e".repeat(64) }, image: { shape: [45, 120] } },
};
const binding = [result.source_id, result.source_sha256!, result.id, result.revision_hash, mask];
const target: NotebookTarget = {
  binding, shape: [45, 120],
  objects: new Map([
    [7, { label: 7, pixels: 3, centroid_index: [4, 10] }],
    [81, { label: 81, pixels: 2, centroid_index: [2, 7.5] }],
    [0xffffffff, { label: 0xffffffff, pixels: 1, centroid_index: [44, 119] }],
  ]),
};
const prefix = binding.join(",");
const header = "source_id,source_sha256,result_id,revision_hash,label_sha256,label,pixel_count,score";
const csv = [header, `${prefix},4294967295,1,-2.503e-11`, `${prefix},7,3,0`, `${prefix},81,2,`];
const encode = (lines: string[]) => new TextEncoder().encode(lines.join("\n")).buffer;

describe("Notebook CSV", () => {
  it("returns all and only safe template fields and joins a shuffled result on exact keys", async () => {
    expect(notebookTemplate(target)).toBe([header, `${prefix},7,3,`, `${prefix},81,2,`, `${prefix},4294967295,1,`, ""].join("\r\n"));
    const bytes = encode(csv);
    const column = await linkNotebookColumn(target, bytes);
    expect(column.readings.get(7)).toEqual({ value: 0, text: "0" });
    expect(column.readings.get(81)?.value).toBeNull();
    expect(column.readings.get(0xffffffff)?.value).toEqual(-2.503e-11);
    expect(column.range).toEqual([-2.503e-11, 0]);
    expect([column.zeros, column.missing]).toEqual([1, 1]);
    expect(column.sha256).toBe(createHash("sha256").update(new Uint8Array(bytes)).digest("hex"));
    expect((await linkNotebookColumn(target, column.bytes)).readings).toEqual(column.readings);
  });

  it("accepts quoted headings and fields, CRLF, UTF-8 units, R NA, negative zero and a constant range", async () => {
    const lines = [header.replace("score", "area (µm²)"), `${prefix},7,3,-0`, `${prefix},81,2,NA`, `${prefix},4294967295,1,0.0`];
    const quoted = lines.map(line => line.split(",").map(field => `"${field}"`).join(",")).join("\r\n");
    const column = await linkNotebookColumn(target, encode(["\uFEFF" + quoted + "\r\n"]));
    expect(column.name).toBe("area (µm²)");
    expect(column.readings.get(7)?.text).toBe("-0");
    expect(column.range[0] === column.range[1]).toBe(true);
    expect([column.zeros, column.missing]).toEqual([2, 1]);
  });

  it.each([
    [0, "f".repeat(32), "another image"], [1, "f".repeat(64), "another image"],
    [2, "f".repeat(32), "result or revision"], [3, "f".repeat(64), "result or revision"],
    [4, "f".repeat(64), "masks differ"], [5, "12", "label is absent"], [5, "7.0", "label is absent"],
    [5, "0", "label is absent"], [6, "99", "Pixel count changed"],
  ] as const)("rejects a single altered identity field %s", async (index, change, error) => {
    const row = csv[2].split(",");
    row[index] = change;
    await expect(linkNotebookColumn(target, encode(csv.with(2, row.join(","))))).rejects.toThrow(error);
  });

  it.each(["Infinity", "-Infinity", "NaN", "1e309", "1e-5000", "0x10", "12e", "=2+3", "@run", " ", "1_000", "9".repeat(65)])(
    "rejects non-decimal, nonfinite or unsafe text %s", async value => {
      await expect(linkNotebookColumn(target, encode(csv.with(3, csv[3] + value)))).rejects.toThrow("finite decimal");
    });

  it("distinguishes duplicates, absent rows and an entirely unfilled template", async () => {
    await expect(linkNotebookColumn(target, encode(csv.with(2, csv[1])))).rejects.toThrow("appears twice");
    await expect(linkNotebookColumn(target, encode(csv.slice(0, 3)))).rejects.toThrow("2 of 3 rows");
    await expect(linkNotebookColumn(target, encode([notebookTemplate(target)]))).rejects.toThrow("at least one number");
  });

  it.each(["Area difference", "Mean signal", "Cell area (µm²)", "Q", "A".repeat(40)])(
    "preserves a readable heading %s from a notebook", async name => {
      const column = await linkNotebookColumn(target, encode(csv.with(0, header.replace("score", name))));
      expect(column.name).toBe(name);
    });

  it.each(["=SUM()", "label", "score,score", "score\n", "../private", "sc\rore", "score\u0000", '"bad"quotes"',
    "A".repeat(41), "Mean  signal", " Mean", "Mean ", "A =5", "A  (µm²)"])(
    "refuses a malformed heading %s without echoing untrusted input", async name => {
      await expect(linkNotebookColumn(target, encode(csv.with(0, header.replace("score", name))))).rejects.toThrow(/template/);
    });

  it("caps bytes and rejects malformed UTF-8", async () => {
    await expect(linkNotebookColumn(target, new ArrayBuffer(1_048_577))).rejects.toThrow("1 MiB");
    await expect(linkNotebookColumn(target, Uint8Array.of(0xff).buffer)).rejects.toThrow("UTF-8");
  });
});

function worker(count = 3) {
  const saved = { ...result, object_count: count };
  const measurements = Array.from({ length: count }, (_, i) => ({
    label: i + 1, voxel_count: 1, index_axes: "YX", measure_kind: "area", centroid_index: [Math.floor(i / 120), i % 120],
  }));
  const info = {
    result_id: saved.id, revision_hash: saved.revision_hash, shape: [45, 120], label_sha256: mask,
    label_ids: measurements.map(row => row.label).reverse(),
  };
  const live = {
    schema: "loci.population/v1", result_id: saved.id, revision_hash: saved.revision_hash,
    source_id: saved.source_id, source_sha256: saved.source_sha256, filtered_count: count, total_count: count,
    rows: [{ ...measurements[0], values: { voxel_count: 1 } }], selected: null,
  };
  const execute = vi.fn(async (op: string, request: { offset: number; limit: number }) => {
    if (op === "correction_info") return info;
    if (op === "population_query") return live;
    if (op !== "result") throw new Error("Unexpected worker operation");
    return { result: saved, total_rows: count, measurements: measurements.slice(request.offset, request.offset + request.limit) };
  });
  return { api: { execute } as unknown as ResearchDesktopApi, info, saved, execute, measurements, live };
}

describe("Live object and mask checks", () => {
  it("reads two complete pages, then checks actual mask IDs independently of order", async () => {
    const { api, execute, saved } = worker(2000);
    const data = await readNotebookTarget(api, saved, () => true);
    expect(data.objects.size).toBe(2000);
    expect(data.binding).toEqual(binding);
    expect(execute.mock.calls).toEqual([
      ["result", { result_id: saved.id, offset: 0, limit: 1000 }],
      ["result", { result_id: saved.id, offset: 1000, limit: 1000 }],
      ["correction_info", { result_id: saved.id, revision_hash: saved.revision_hash }],
      ["population_query", { result_id: saved.id, revision_hash: saved.revision_hash, offset: 0, limit: 1, plot_limit: 1 }],
    ]);
  });

  it("refuses a changed source or population even when both old measurement and current mask labels match", async () => {
    const { api, live } = worker();
    live.source_sha256 = "f".repeat(64);
    await expect(readNotebookTarget(api, result, () => true)).rejects.toThrow("masks changed");
    live.source_sha256 = result.source_sha256;
    live.rows[0].values.voxel_count++;
    await expect(readNotebookTarget(api, result, () => true)).rejects.toThrow("masks changed");
  });

  it.each(["replaced source", "stale result", "mask revision", "wrong shape", "wrong IDs", "duplicates", "absent hash", "centroid", "short page", "duplicate measurement"])(
    "fails closed on %s", async issue => {
      const { api, info, saved, measurements } = worker();
      if (issue === "replaced source") saved.source_sha256 = "f".repeat(64);
      if (issue === "stale result") saved.revision_hash = "f".repeat(64);
      if (issue === "mask revision") info.revision_hash = "f".repeat(64);
      if (issue === "wrong shape") info.shape.reverse();
      if (issue === "wrong IDs") info.label_ids[1] = 11;
      if (issue === "duplicates") info.label_ids[1] = 1;
      if (issue === "absent hash") info.label_sha256 = "";
      if (issue === "centroid") measurements[0].centroid_index[0] = 45;
      if (issue === "short page") measurements.pop();
      if (issue === "duplicate measurement") measurements[1].label = 1;
      await expect(readNotebookTarget(api, result, () => true)).rejects.toThrow("masks changed");
    });

  it("does not request another page or mask for a superseded read", async () => {
    const { api, execute, saved } = worker(2000);
    await expect(readNotebookTarget(api, saved, () => execute.mock.calls.length === 0)).rejects.toThrow();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("keeps unsupported, unbound, volumetric and oversized targets out of this view", () => {
    for (const changes of [{ schema: "loci.research-result/v2" as const }, { source_sha256: undefined },
      { object_count: 2001 }, { object_count: 0 }, ...[[1, 45, 120], [5000, 5000]].map(shape => ({
        arrays: { labels: { ...result.arrays!.labels, shape }, image: { shape } },
      }))]) expect(supportsNotebook({ ...result, ...changes })).toBe(false);
  });
});
