// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createHash, webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ResearchResult, ResearchSource } from "../shared/research-contracts";
import { CellPaintingPanel, type CellPaintingSession } from "./CellPaintingPanel";

beforeEach(() => { vi.stubGlobal("crypto", webcrypto); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Synthetic field in acquisition order, with sparse labels and signed features at both ends of each row.
const dimensions = { x: 512, y: 256, t: 1, c: 5, z: 1, s: 1 };
const names = ["Mito", "AGP", "rna", "ER", "Dna"];
const source: ResearchSource = {
  id: "1".repeat(32), sha256: "2".repeat(64), name: "=Untrusted\tfield", source_kind: "native",
  metadata: { selected_series: 0, levels: [{ index: 0, dimensions }], axes: "TCZYX",
    channel_names: names, channel_dtypes: Array(5).fill("uint16"), sample_semantics: "none" },
};
const selection = { x: 0, y: 0, width: 512, height: 256, t: 0, z: 0, c: 4, level: 0 };
const mask: ResearchResult = {
  id: "3".repeat(32), source_id: source.id, source_sha256: source.sha256, kind: "external-labels",
  revision_hash: "4".repeat(64), object_count: 6, created_at: "2026-12-27", selection,
  arrays: { labels: { shape: [256, 512] } },
};
const edit = { ...mask, id: "5".repeat(32), parent_id: mask.id, kind: "corrected-labels", revision_hash: "6".repeat(64) };
const modelSha256 = "7".repeat(64);
const indices = [4, 2, 3, 1, 0];
const features = (first: number, last: number) => [first, ...Array<number>(670).fill(0), last];
const rows = [
  { label: 3, center_yx: [0, 255], padded_pixels: 8192, features: features(1, 1) },
  { label: 7, center_yx: [128.25, 255.5], padded_pixels: 0, features: features(1, 0) },
  { label: 13, center_yx: [75.5, 200.25], padded_pixels: 0, features: features(3, 4) },
  { label: 24, center_yx: [100, 95], padded_pixels: 0, features: features(2, 2) },
  { label: 55, center_yx: [187, 150], padded_pixels: 0, features: features(-0, Math.fround(0.1)) },
  { label: 2147483647, center_yx: [120, 430], padded_pixels: 0, features: features(-0.125, 0) },
];
const digest = (values: { features: number[] }[]) => createHash("sha256")
  .update(new Float32Array(values.flatMap(v => v.features))).digest("hex");
const output = {
  features_sha256: digest(rows),
  schema: "loci.cell-painting/v1", model_id: "deepprofiler-cell-painting-v1", model_sha256: modelSha256,
  source_id: source.id, source_sha256: source.sha256, result_id: mask.id, revision_hash: mask.revision_hash,
  channels: ["DNA", "RNA", "ER", "AGP", "Mito"], channel_indices: indices,
  layer: "block6a_activation", feature_count: 672, total: rows.length, rows, metadata: { notes: "=Untrusted" },
};
const props = () => ({
  source, results: [mask], selected: mask, activeLabel: 7, modelSha256, busy: false,
  onSelect: vi.fn(), onLocate: vi.fn(), onProfile: vi.fn(async (): Promise<unknown> => output),
});
const button = (name: string) => screen.getByRole("button", { name });
const select = (name: string) => screen.getByRole("combobox", { name });
const change = (name: string, value: number | string) => fireEvent.change(select(name), { target: { value: String(value) } });
const find = () => button("Find similar cells");
const run = async () => { fireEvent.click(find()); return screen.findByRole("table"); };
const withNames = (channel_names?: string[]) => ({ ...source, metadata: { ...source.metadata, channel_names } });
const labels = () => within(screen.getByRole("table")).getAllByRole("button").map(b => Number(b.textContent));

it("maps only exact metadata in model order and ranks cosine descending with ties by label", async () => {
  const p = props();
  render(<CellPaintingPanel {...p} activeLabel={null}/>);
  const mapping = screen.getByText("Channel mapping");
  expect(mapping.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(mapping);
  expect(screen.getByText("DNA").parentElement).toHaveTextContent("DNAChannel 5");
  const table = await run();
  expect(table).toHaveAccessibleName("Appearance relative to cell 7");
  expect(p.onProfile).toHaveBeenCalledExactlyOnceWith(mask, indices);
  expect(select("Reference cell")).toHaveValue("7");
  expect(labels()).toEqual([3, 24, 13, 55, 2147483647]);
  const values = within(table).getAllByRole("row").slice(1);
  expect(values[0]).toHaveTextContent("0.7071Zero-padded");
  expect(values[1]).toHaveTextContent("0.7071Full");
  expect(values[2]).toHaveTextContent("0.6000");
  expect(values[3]).toHaveTextContent("0.0000");
  expect(values[4]).toHaveTextContent("-1.0000");
});

it("separates locating from changing the reference, including keyboard navigation and padded references", async () => {
  const p = { ...props(), activeLabel: 3 };
  const view = render(<CellPaintingPanel {...p}/>);
  await run();
  expect(select("Reference cell")).toHaveDisplayValue(/Cell 3.*Zero-padded/);
  expect(screen.getByText(/Reference crop has .* zero-padded pixels/)).toBeVisible();
  fireEvent.click(button("Locate reference cell 3"));
  expect(p.onLocate).toHaveBeenCalledExactlyOnceWith(3);
  change("Reference cell", 7);
  const order = labels();
  const first = button("Locate cell 3"), second = button("Locate cell 24"), last = button("Locate cell 2147483647");
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(second).toHaveFocus();
  fireEvent.keyDown(second, { key: "End" });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: "Home" });
  expect(first).toHaveFocus();
  expect(p.onLocate).toHaveBeenCalledTimes(1);
  fireEvent.click(second);
  expect(p.onLocate).toHaveBeenNthCalledWith(2, 24);
  view.rerender(<CellPaintingPanel {...p} activeLabel={24}/>);
  expect(second.closest("tr")).toHaveAttribute("aria-selected", "true");
  expect(select("Reference cell")).toHaveValue("7");
  expect(labels()).toEqual(order);
  fireEvent.click(screen.getByText("0.6000"));
  expect(p.onLocate).toHaveBeenNthCalledWith(3, 13);
  fireEvent.click(button("Use cell 24 as reference"));
  expect(select("Reference cell")).toHaveValue("24");
  expect(select("Reference cell")).toHaveFocus();
  expect(labels()).toEqual([3, 13, 7, 55, 2147483647]);
  expect(p.onProfile).toHaveBeenCalledTimes(1);
});

it("keeps all 255 neighbours at the field limit and clamps floating-point overshoot at both ends", async () => {
  const largest = { ...mask, object_count: 256 };
  const p = props();
  // sqrt(26) squared rounds below 26, so these vectors exercise the clamp before display rounding.
  const many = Array.from({ length: 256 }, (_, i) => ({
    label: i + 1, center_yx: [64 + 8 * Math.floor(i / 16), 64 + 8 * (i % 16)], padded_pixels: 0,
    features: i < 128 ? features(1, 5) : features(-1, -5),
  }));
  p.onProfile.mockResolvedValue({ ...output, rows: many, features_sha256: digest(many), total: many.length });
  render(<CellPaintingPanel {...p} results={[largest]} selected={largest}/>);
  const body = (await run() as HTMLTableElement).tBodies[0];
  expect(body.rows).toHaveLength(255);
  expect(body.rows[0].cells[1]).toHaveAttribute("title", "1");
  expect(body.rows[126].cells[0]).toHaveTextContent("128");
  expect(body.rows[127].cells[1]).toHaveAttribute("title", "-1");
  expect(body.rows[254].cells[0]).toHaveTextContent("256");
});

it("prefers a full crop over a closer padded crop without a matching active object", async () => {
  const two = { ...mask, object_count: 2 };
  const p = props();
  p.onProfile.mockResolvedValue({ ...output, rows: [rows[0], rows[5]], features_sha256: digest([rows[0], rows[5]]), total: 2 });
  render(<CellPaintingPanel {...p} results={[two]} selected={two}/>);
  await run();
  expect(select("Reference cell")).toHaveValue("2147483647");
  expect(labels()).toEqual([3]);
});

it("marks positive crop overlap on both axes, even at field edges, without filtering or reordering", async () => {
  const p = props();
  const centres = [[0, 255], [128, 255], [0, 383], [127.999, 382.999], [0, 255], [8, 0]];
  p.onProfile.mockResolvedValue({ ...output, rows: rows.map((row, i) => ({
    ...row, center_yx: centres[i], padded_pixels: [8192, 0, 8192, 0, 8192, 11776][i],
  })) });
  render(<CellPaintingPanel {...p} activeLabel={3}/>);
  const table = await run();
  expect(labels()).toEqual([24, 13, 7, 55, 2147483647]);
  expect(screen.getByText(/Overlapping crops may share pixels/)).toBeVisible();
  const flags = within(table).getAllByRole("img", { name: "Overlaps the reference crop" });
  expect(flags.map(flag => flag.closest("tr")?.cells[0].textContent)).toEqual(["24", "55"]);
  const hint = "Shares some of the reference crop. Similarity can include the same pixels.";
  expect(flags[0]).toHaveAttribute("title", hint);
  expect(button("Locate cell 55")).toHaveAccessibleDescription(hint);
  expect(button("Locate cell 7")).not.toHaveAccessibleDescription();
  expect(button("Locate cell 13")).not.toHaveAccessibleDescription();
  change("Reference cell", 2147483647);
  expect(screen.queryByText(/Overlapping crops/)).toBeNull();
  expect(screen.queryByRole("img")).toBeNull();
  expect(p.onProfile).toHaveBeenCalledTimes(1);
});

it("keeps unknown channels blank, reserves known channels, and invalidates profiles on manual changes", async () => {
  const p = { ...props(), source: withNames(["Mito", "AGP", "RNA dye", "ER", "DAPI"]) };
  const view = render(<CellPaintingPanel {...p}/>);
  expect(select("DNA")).toHaveValue("-1");
  expect(select("RNA")).toHaveValue("-1");
  expect(select("Mito")).toBeDisabled();
  expect(within(select("DNA")).getByRole("option", { name: /Mito/ })).toBeDisabled();
  expect(find()).toBeDisabled();
  change("DNA", 2);
  expect(within(select("RNA")).getByRole("option", { name: /RNA dye/ })).toBeDisabled();
  change("RNA", 4);
  expect(find()).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("DNA channel 3");
  change("DNA", -1);
  change("RNA", 2);
  change("DNA", 4);
  await run();
  expect(p.onProfile).toHaveBeenCalledExactlyOnceWith(mask, indices);
  fireEvent.click(screen.getByText("Match channels"));
  change("RNA", -1);
  expect(screen.queryByRole("table")).toBeNull();
  expect(find()).toBeDisabled();
  change("RNA", 2);
  expect(find()).toBeEnabled();
  expect(screen.queryByRole("table")).toBeNull();
  view.rerender(<CellPaintingPanel {...p} source={withNames()}/>);
  for (const role of output.channels) expect(select(role)).toHaveValue("-1");
  view.rerender(<CellPaintingPanel {...p} source={withNames(["DNA", "AGP", "rna", "ER", "Dna"])}/>);
  expect(screen.getByRole("status")).toHaveTextContent(/one channel named DNA/);
  expect(screen.queryByRole("button")).toBeNull();
});

it("offers only complete native fields of five same-type scalar channels", () => {
  const p = props();
  const view = render(<CellPaintingPanel {...p}/>);
  for (const patch of [
    { source_kind: "medical" as const }, { derivation: {} }, { locator_state: "relink-required" as const },
    ...[{ sample_semantics: "RGB" }, { channel_dtypes: ["uint8", "uint8", "uint8", "uint8", "uint16"] },
      { channel_dtypes: Array(5).fill("float32") }, { channel_dtypes: Array(4).fill("uint16") },
      ...[{ s: 3 }, { t: 2 }, { z: 2 }, { c: 6 }, { x: 2049 }, { y: 127 }].map(d => ({
        levels: [{ index: 0, dimensions: { ...dimensions, ...d } }],
      }))].map(meta => ({ metadata: { ...source.metadata, ...meta } })),
  ]) {
    view.rerender(<CellPaintingPanel {...p} source={{ ...source, ...patch }}/>);
    expect(screen.queryByRole("button")).toBeNull();
  }
  view.rerender(<CellPaintingPanel {...p} source={{ ...source,
    metadata: { ...source.metadata, channel_dtypes: Array(5).fill("uint8") } }}/>);
  expect(find()).toBeEnabled();
});

it("offers the exact saved nuclear masks and their bounded edits, including remeasurements", () => {
  const p = props();
  const remeasured = { ...edit, id: "8".repeat(32), parent_id: edit.id, kind: "remeasured-labels" };
  const roots = ["segmentation", "adaptive-segmentation", "cellpose-segmentation", "stardist-nuclei-2d",
    "instanseg-nuclei-2d", "microsam-box-2d"].map((kind, i) => ({ ...mask, id: i.toString().padStart(32, "0"), kind }));
  const valid = [mask, edit, remeasured, ...roots];
  const excluded = { ...mask, id: "excluded", review: { disposition: "excluded" } };
  const invalid = [
    excluded, { ...edit, id: "excluded-parent", parent_id: excluded.id }, { ...edit, id: "cycle", parent_id: "cycle" },
    { ...edit, id: "missing", parent_id: "absent" }, { ...mask, id: "cells", kind: "instanseg-cells-2d" },
    { ...edit, id: "edit-cells", parent_id: "cells" }, { ...mask, id: "large", object_count: 257 },
    { ...mask, id: "one", object_count: 1 }, { ...mask, id: "wrong-hash", source_sha256: "a".repeat(64) },
    { ...mask, id: "other-source", source_id: "b".repeat(32) }, { ...edit, id: "changed", parent_id: "other-source" },
    { ...mask, id: "transposed", arrays: { labels: { shape: [512, 256] } } },
    { ...mask, id: "axes", geometry: { axes: "ZYX" } }, { ...mask, id: "series", series: 1 },
    ...[{ z_stop: 1 }, { level: 1 }, { z: 1 }, { t: 1 }, { x: 1 }, { y: 1 }, { width: 511 }, { height: 255 }, { c: 2 }]
      .map((s, i) => ({ ...mask, id: "plane-" + i, selection: { ...selection, ...s } })),
  ];
  const view = render(<CellPaintingPanel {...p} results={[...valid, ...invalid]}/>);
  const picker = select("Nuclear mask");
  expect(within(picker).getAllByRole("option").map(option => (option as HTMLOptionElement).value))
    .toEqual(valid.map(m => m.id));
  change("Nuclear mask", remeasured.id);
  expect(p.onSelect).toHaveBeenCalledExactlyOnceWith(remeasured);
  const history = [mask];
  for (let i = 1; i <= 64; i++)
    history.push({ ...edit, id: i.toString(16).padStart(32, "0"), parent_id: history[i - 1].id });
  view.rerender(<CellPaintingPanel {...p} results={history}/>);
  expect(within(picker).getAllByRole("option")).toHaveLength(64);
  view.rerender(<CellPaintingPanel {...p} results={invalid}/>);
  expect(screen.getByText(/2–256 nuclei/)).toBeVisible();
  expect(screen.getByText(/DNA channel 5/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it("drops previous comparisons when declarations change and refuses conflicting roles", async () => {
  const p = props();
  const declarations = names.map((name, index) => ({ name, index, marker: "", fluorophore: "", declaration: "" }));
  const view = render(<CellPaintingPanel {...p}/>);
  await run();
  view.rerender(<CellPaintingPanel {...p} declarations={declarations}/>);
  expect(screen.queryByRole("table")).toBeNull();
  expect(find()).toBeEnabled();
  await run();
  const conflict = declarations.map(d => d.index === 3 ? { ...d, marker: "RNA" } : d);
  view.rerender(<CellPaintingPanel {...p} declarations={conflict}/>);
  expect(screen.getByText(/channel declarations conflict/)).toBeVisible();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button", { name: "Find similar cells" })).toBeNull();
  view.rerender(<CellPaintingPanel {...p} declarations={declarations}/>);
  expect(screen.queryByRole("table")).toBeNull();
});

it("rejects stale bindings and malformed rows without displaying partial comparisons", async () => {
  const p = props();
  render(<CellPaintingPanel {...p}/>);
  const badRow = (patch: Partial<typeof rows[number]>) => ({ rows: [{ ...rows[0], ...patch }, ...rows.slice(1)] });
  for (const bad of [
    { schema: "other" }, { source_id: "f".repeat(32) }, { source_sha256: "f".repeat(64) },
    { result_id: edit.id }, { revision_hash: edit.revision_hash }, { model_id: "unbound" }, { model_sha256: "f".repeat(64) },
    { layer: "pool5" }, { feature_count: 1280 }, { channels: ["DNA", "ER", "RNA", "AGP", "Mito"] },
    { channel_indices: [4, 2, 3, 1, 1] }, { channel_indices: [4, 3, 2, 1, 0] }, { channel_indices: indices.slice(1) },
    { total: 5 }, { features_sha256: "0".repeat(64) }, badRow({ features: features(42, 42) }), { rows: rows.slice(1) }, { rows: [...rows].reverse() },
    { rows: [...rows.slice(0, -1), { ...rows[5], label: 2147483648 }] },
    badRow({ label: 0 }), badRow({ label: 1.5 }), badRow({ label: 7 }),
    badRow({ center_yx: [256, 0] }), badRow({ center_yx: [20, 512] }), badRow({ center_yx: [10, NaN] }),
    badRow({ padded_pixels: -1 }), badRow({ padded_pixels: 16384 }), badRow({ padded_pixels: 4.5 }),
    badRow({ features: [1] }), badRow({ features: features(0, 0) }), badRow({ features: features(1, Infinity) }),
    badRow({ features: features(NaN, 1) }), badRow({ features: features(0.1, 1) }),
  ]) {
    p.onProfile.mockResolvedValueOnce({ ...output, ...bad });
    await act(async () => { fireEvent.click(find()); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
    expect(screen.queryByRole("table")).toBeNull();
  }
  await run();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("copies all precise similarities and 672 native features with the exact comparison bindings", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<CellPaintingPanel {...props()}/>);
  await run();
  fireEvent.click(button("Copy similarities"));
  await screen.findByText("Similarities copied");
  const parse = (i: number) => writeText.mock.calls[i][0].split("\n").map(line => line.split("\t"));
  const [columns, ...scores] = parse(0);
  expect(columns).toEqual(["reference_label", "label", "center_y_px", "center_x_px", "padded_pixels",
    "reference_padded_pixels", "source_id", "source_sha256", "mask_id", "mask_revision", "model_id",
    "model_sha256", "layer", "DNA_index_0_based", "RNA_index_0_based", "ER_index_0_based", "AGP_index_0_based",
    "Mito_index_0_based", "overlaps_reference_crop", "cosine_similarity"]);
  expect(scores.map(row => Number(row[1]))).toEqual(labels());
  expect(scores.map(row => row[18])).toEqual(["false", "false", "true", "true", "false"]);
  expect(scores[0]).toEqual(["7", "3", "0", "255", "8192", "0", source.id, source.sha256, mask.id,
    mask.revision_hash, output.model_id, modelSha256, output.layer, "4", "2", "3", "1", "0", "false", String(1 / Math.sqrt(2))]);
  expect(scores.at(-1)?.at(-1)).toBe("-1");
  change("Reference cell", 3);
  fireEvent.click(button("Copy features"));
  await screen.findByText(/Copied 672 features/);
  const [headers, ...raw] = parse(1);
  expect(headers.slice(0, 18)).toEqual(columns.slice(0, 18));
  expect(headers.slice(18)).toEqual(Array.from({ length: 672 }, (_, i) => "feature_" + i));
  expect(raw).toHaveLength(rows.length);
  raw.forEach((r, i) => {
    expect(r.slice(0, 6)).toEqual(["3", String(rows[i].label), ...rows[i].center_yx.map(String), String(rows[i].padded_pixels), "8192"]);
    expect(r.slice(6, 18)).toEqual(scores[0].slice(6, 18));
    expect(r.slice(18).map(Number)).toEqual(rows[i].features);
  });
  for (const [text] of writeText.mock.calls) expect(text).not.toContain("Untrusted");
  writeText.mockRejectedValueOnce(new Error("denied"));
  fireEvent.click(button("Copy features"));
  await screen.findByText("Clipboard unavailable");
});

it("does not acknowledge an earlier clipboard write against a new reference", async () => {
  let finish!: () => void;
  const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<CellPaintingPanel {...props()}/>);
  await run();
  fireEvent.click(button("Copy similarities"));
  expect(writeText).toHaveBeenCalledTimes(1);
  change("Reference cell", 13);
  await act(async () => finish());
  expect(screen.queryByText("Similarities copied")).toBeNull();
});

it("retains the exact manual comparison through raw detach and return, even with multiple masks", async () => {
  const session: CellPaintingSession = {};
  const p = { ...props(), results: [mask, edit], source: withNames(), session };
  const view = render(<CellPaintingPanel {...p}/>);
  output.channels.forEach((role, i) => change(role, indices[i]));
  await run();
  change("Reference cell", 13);
  const order = labels();
  view.unmount();
  const raw = render(<CellPaintingPanel {...p} selected={null} activeLabel={null}/>);
  expect(select("Nuclear mask")).toHaveValue(mask.id);
  expect(select("Reference cell")).toHaveValue("13");
  expect(labels()).toEqual(order);
  expect(button("Locate cell 3")).toBeDisabled();
  fireEvent.click(screen.getByText("Zero-padded"));
  expect(p.onLocate).not.toHaveBeenCalled();
  fireEvent.click(button("Show masks"));
  expect(p.onSelect).toHaveBeenCalledExactlyOnceWith(mask);
  raw.rerender(<CellPaintingPanel {...p} busy/>);
  expect(button("Locate cell 3")).toBeDisabled();
  expect(select("Reference cell")).toBeDisabled();
  raw.rerender(<CellPaintingPanel {...p} activeLabel={24}/>);
  expect(button("Locate cell 3")).toBeEnabled();
  expect(select("Reference cell")).toHaveValue("13");
  expect(labels()).toEqual(order);
  expect(p.onProfile).toHaveBeenCalledTimes(1);
  raw.rerender(<CellPaintingPanel {...p} selected={edit}/>);
  expect(screen.queryByRole("table")).toBeNull();
  raw.rerender(<CellPaintingPanel {...p}/>);
  expect(screen.queryByRole("table")).toBeNull();
  expect(find()).toBeDisabled();
});

it("clears cached profiles on field, mask revision, role, model, exclusion, or study changes", async () => {
  const p = { ...props(), session: {} as CellPaintingSession };
  const view = render(<CellPaintingPanel {...p}/>);
  const next = { ...mask, revision_hash: edit.revision_hash };
  for (const override of [
    { source: { ...source, sha256: "a".repeat(64) } }, { results: [next], selected: next },
    { source: withNames(["AGP", "Mito", "rna", "ER", "Dna"]) },
    { modelSha256: "c".repeat(64) }, { results: [{ ...mask, review: { disposition: "excluded" } }] },
  ]) {
    await run();
    view.rerender(<CellPaintingPanel {...p} {...override}/>);
    expect(screen.queryByRole("table")).toBeNull();
    view.rerender(<CellPaintingPanel {...p}/>);
    expect(screen.queryByRole("table")).toBeNull();
  }
  await run();
  view.rerender(<CellPaintingPanel {...p} session={{}}/>);
  expect(screen.queryByRole("table")).toBeNull();
  expect(find()).toBeEnabled();
});

it("drops late replies on a mask change or unmount and leaves a failed query retryable", async () => {
  const p = { ...props(), session: {} as CellPaintingSession };
  let finish!: (result: unknown) => void;
  const defer = () => new Promise<unknown>(resolve => { finish = resolve; });
  p.onProfile.mockImplementationOnce(defer).mockImplementationOnce(defer).mockRejectedValueOnce(new Error("Mask changed"));
  const view = render(<CellPaintingPanel {...p}/>);
  fireEvent.click(find());
  expect(button("Comparing cells…")).toBeDisabled();
  expect(select("Nuclear mask")).toBeDisabled();
  const next = { ...mask, revision_hash: edit.revision_hash };
  view.rerender(<CellPaintingPanel {...p} selected={next} results={[next]}/>);
  view.rerender(<CellPaintingPanel {...p}/>);
  await act(async () => finish(output));
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(find());
  view.unmount();
  await act(async () => finish(output));
  render(<CellPaintingPanel {...p}/>);
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(find());
  await screen.findByText("Mask changed");
  expect(find()).toBeEnabled();
  await run();
  expect(screen.queryByRole("alert")).toBeNull();
});
