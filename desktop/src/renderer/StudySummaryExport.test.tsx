// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import { StudySummaryExport } from "./StudySummaryExport";

afterEach(cleanup);
const sources = ["First", "Second", "Third"].map((name, i) => ({
  name, id: String(i + 1).repeat(32), sha256: String(i + 1).repeat(64), metadata: {},
}));
const results: ResearchResult[] = sources.map((source, i) => ({
  id: String(i + 4).repeat(32), revision_hash: String(i + 4).repeat(64), created_at: "today",
  source_id: source.id, source_sha256: source.sha256, object_count: i, kind: "segmentation",
  arrays: { labels: { shape: [4, 5], dtype: "uint16" } },
}));
const study: ResearchSnapshot = {
  project: { title: "Test" }, sources, results, samples: [], jobs: [], operations: {},
  recipes: [], displays: [], selections: [],
};
const data = {
  purpose: "provisional", unit: "um^2", images_only: true, summaries: [],
  record_audit: results.map(row => ({ source_id: row.source_id, result_id: row.id, revision_hash: row.revision_hash, excluded: false })),
  images: results.map((row, i) => ({
    source_id: row.source_id, result_id: row.id, revision: row.revision_hash,
    sample_revision: null, n_objects: row.object_count, mean: [null, 0, 1.23456789][i],
  })),
};
const button = (name: string) => screen.getByRole("button", { name });
const choose = (name: string) => fireEvent.click(button(name));
function setup(snapshot = study, execute = vi.fn().mockResolvedValue(data)) {
  const failed = vi.fn();
  const api = { execute, reviewResult: vi.fn(), exportReviewPackage: vi.fn(), exportBatch: vi.fn() } as unknown as ResearchDesktopApi;
  const onSamples = vi.fn();
  const onShowResult = vi.fn();
  const show = (current: ResearchSnapshot, busy = false) => <StudySummaryExport snapshot={current} api={api}
    busy={busy} onBusyChange={vi.fn()} refresh={vi.fn()} onSamples={onSamples} onExportTables={vi.fn()} onShowResult={onShowResult} shownResult={snapshot.results[0]}
    report={async work => { try { return await work(); } catch (error) { failed(error); } }}
    />;
  const view = render(show(snapshot));
  return { api, failed, onSamples, onShowResult, update: (current: ResearchSnapshot, busy = false) => view.rerender(show(current, busy)) };
}

it("only offers native outlines for whole RGB planes and explains incompatible selections before opening a picker", () => {
  const mixed = structuredClone(study);
  for (const [i, source] of mixed.sources.entries()) {
    source.metadata = { dimensions: { x: 5, y: 4, c: 1, t: 1, z: 1 }, sample_semantics: "RGB",
      channel_dtypes: [i === 1 ? "uint16" : "uint8"] };
    mixed.results[i].selection = { x: 0, y: 0, width: i === 2 ? 3 : 5, height: 4, c: 0, z: 0, t: 0, level: 0 };
  }
  const { api, update } = setup(mixed);
  const title = screen.getByText("Images with outlines");
  expect(title.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(title);
  fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Measurements" } });
  const save = button("Export counts & outlines…");
  const [whole, deep, crop] = screen.getAllByRole("checkbox");
  expect(save).toBeDisabled();
  fireEvent.click(whole);
  expect(save).toBeEnabled();
  for (const extra of [deep, crop]) {
    fireEvent.click(extra);
    expect(screen.getByText(/full 8-bit RGB plane/)).toBeVisible();
    expect(save).toBeDisabled();
    fireEvent.click(extra);
    expect(save).toBeEnabled();
  }
  update({ ...mixed, results: mixed.results.slice(1) });
  expect(screen.queryByText("Images with outlines")).toBeNull();
  expect(api.exportReviewPackage).not.toHaveBeenCalled();
});

it("summarizes all three fields without creating assignments or reviews and keeps empties distinct from zero", async () => {
  const { api, onSamples } = setup();
  expect(screen.getByText("Reviewed result bundles").closest("details")).not.toHaveAttribute("open");
  expect(screen.queryByText("Images with outlines")).toBeNull();
  choose("Select all"); choose("Summarize");
  const table = within(await screen.findByRole("table", { name: "Image means" }));
  expect(api.execute).toHaveBeenCalledExactlyOnceWith("study_summary", {
    purpose: "provisional", result_ids: results.map(item => item.id), value: "measure",
  });
  expect(table.getByText("Mean (µm²)")).toBeVisible();
  const cells = table.getAllByRole("cell");
  expect(cells.slice(0, 5).map(cell => cell.textContent)).toEqual(["0", "—", "1", "0", "2"]);
  const number = table.getByText("≈ 1.23457");
  fireEvent.click(number);
  expect(table.getByText("1.23456789")).toBeVisible();
  expect(screen.queryByText("Biological replicates")).toBeNull();
  expect(api.reviewResult).not.toHaveBeenCalled();
  choose("Open Samples"); expect(onSamples).toHaveBeenCalledOnce();
  choose("Edit selection");
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(3);
  choose("Clear selection");
  expect(screen.queryByRole("table", { name: "Image means" })).toBeNull();
  expect(button("Summarize")).toBeDisabled();
});

it("selects one named method across fields and leaves ambiguous repeats to the researcher", () => {
  const other = results.map((row, i) => ({ ...row, id: "abc"[i].repeat(32), kind: "cellpose-segmentation" }));
  const repeat = { ...other[1], id: "d".repeat(32), revision_hash: "e".repeat(64) };
  setup({ ...study, results: [...results, ...other, repeat] });
  const methods = screen.getByLabelText("Select results by method");
  expect(within(methods).getByText("Cellpose segmentation (2 images)")).toBeInTheDocument();
  fireEvent.change(methods, { target: { value: "Cellpose segmentation" } });
  const picked = () => [...document.querySelectorAll<HTMLInputElement>("[data-study-result]:checked")].map(el => el.dataset.studyResult);
  expect(picked()).toEqual([other[0].id, other[2].id]);
  expect(screen.queryByLabelText("Select results by method")).toBeNull();
  choose("Clear selection");
  expect(picked()).toEqual([]);
});

const trained = results.map((row, i) => ({
  ...row, id: "abc"[i].repeat(32), method_label: "Loci trained cell model",
  trained_model_name: "Watershed segmentation", trained_model_sha256: "a".repeat(64),
}));

it("selects a verified model separately from a built-in with the same name", () => {
  const native = results.map(row => ({ ...row, method_label: trained[0].trained_model_name }));
  setup({ ...study, results: [...native, ...trained] });
  const methods = screen.getByLabelText("Select results by method");
  expect(within(methods).getByText("Watershed segmentation (3 images)")).toBeInTheDocument();
  const model = within(methods).getByText("Model “Watershed segmentation” (3 images)") as HTMLOptionElement;
  fireEvent.change(methods, { target: { value: model.value } });
  const picked = [...document.querySelectorAll<HTMLInputElement>("[data-study-result]:checked")];
  expect(picked.map(el => el.dataset.studyResult)).toEqual(trained.map(row => row.id));
});

it("leaves different cards with the same name and unverifiable predictions to manual selection", () => {
  const copies = trained.map((row, i) => ({
    ...row, id: "def"[i].repeat(32), trained_model_name: undefined, trained_model_sha256: undefined,
  }));
  const other = { ...trained[2], trained_model_sha256: "b".repeat(64) };
  setup({ ...study, results: [...results, trained[0], trained[1], other, ...copies] });
  const methods = screen.getByLabelText("Select results by method");
  expect(within(methods).getByText("Segmentation (3 images)")).toBeInTheDocument();
  expect(within(methods).queryByText(/Watershed|trained cell model/)).toBeNull();
  fireEvent.click(document.querySelector(`[data-study-result="${other.id}"]`)!);
  expect(screen.queryByRole("option", { name: /Watershed|trained cell model/ })).toBeNull();
});

it("never chooses between revisions or replaces a manual choice", () => {
  const variant = { ...results[0], id: "e".repeat(32), revision_hash: "f".repeat(64) };
  const excluded = { ...results[1], review: { disposition: "excluded" } };
  const agent = { ...variant, id: "8".repeat(32), source_id: "9".repeat(32), review: { actor: "agent" as const, disposition: "reviewed" } };
  setup({ ...study, results: [results[0], variant, excluded, agent, results[2]] });
  const choices = screen.getAllByRole("checkbox") as HTMLInputElement[];
  fireEvent.click(choices[1]);
  choose("Add 1 single result");
  expect(choices.map(row => row.checked)).toEqual([false, true, false, false, true]);
  fireEvent.click(choices[0]);
  expect(button("Summarize")).toBeDisabled();
  expect(screen.getByText("Choose one revision per image.")).toBeVisible();
  fireEvent.click(choices[1]); fireEvent.click(choices[3]);
  expect(button("Summarize")).toBeDisabled();
  expect(screen.getByText(/An agent triaged/)).toBeVisible();
});

it.each(["sample", "review", "revision"])("hides stale values on changed %s", async change => {
  const { update } = setup();
  choose("Select all"); choose("Summarize");
  await screen.findByText("Provisional summary");
  const current = structuredClone(study);
  if (change === "sample") current.samples = [{ id: sources[0].id, revision: 1, data: { study: "Test", sample: "A", condition: "c" } }];
  if (change === "review") current.results[0].review = { disposition: "excluded" };
  if (change === "revision") current.results[0].revision_hash = "7".repeat(64);
  update(current);
  expect(screen.queryByText("Provisional summary")).toBeNull();
  if (change === "revision") {
    expect(button("Summarize")).toBeDisabled();
    expect(button("Export tables…")).toBeDisabled();
  }
});

it("links repeated names to the exact summarized image and revision without disturbing the selection", async () => {
  const same = structuredClone(study);
  same.sources.forEach(source => { source.name = "tile.tif"; });
  const { api, onShowResult, update } = setup(same);
  choose("Select all"); choose("Summarize");
  const table = within(await screen.findByRole("table", { name: "Image means" }));
  expect(screen.getByText(/3 objects in 3 images/)).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
  const images = table.getAllByRole("button", { name: /^Show result on tile\.tif, Image / });
  expect(images).toHaveLength(3);
  expect(images[0]).toHaveAttribute("aria-current", "true");
  expect(images[1]).not.toHaveAttribute("aria-current");
  fireEvent.click(images[1]);
  expect(onShowResult).toHaveBeenCalledExactlyOnceWith(same.results[1]);
  update(same, true);
  expect(images[2]).toBeDisabled();
  update(same);
  choose("Export tables…");
  expect(api.execute).toHaveBeenCalledOnce();
  expect(api.reviewResult).not.toHaveBeenCalled();
});

it("does not show a late measurement for a different assignment or review", async () => {
  const stale = structuredClone(data);
  stale.record_audit[2].excluded = true;
  const { failed } = setup(study, vi.fn().mockResolvedValue(stale));
  choose("Select all");
  await act(async () => { choose("Summarize"); });
  expect(failed).toHaveBeenCalledOnce();
  expect(screen.queryByText("Provisional summary")).toBeNull();
});
