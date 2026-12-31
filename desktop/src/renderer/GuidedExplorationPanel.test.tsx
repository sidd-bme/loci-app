// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchJob, ResearchRecipe, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { GuidedExplorationPanel } from "./GuidedExplorationPanel";
afterEach(cleanup);
const source: ResearchSource = { id: "a".repeat(32), sha256: "b".repeat(64), source_kind: "native", name: "Synthetic.ome.tif",
  metadata: { axes: "TCZYX", dimensions: { t: 3, c: 3, z: 3, y: 256, x: 256, s: 1 }, channel_dtypes: ["uint8", "uint8", "uint8"], sample_semantics: "none" } };
const selection: ResearchSelection = { t: 1, c: 2, z: 1, x: 8, y: 16, width: 32, height: 24, level: 0 };
const configurations = [{ threshold: 64, min_size: 4 }, { threshold: 128, min_size: 4 }, { threshold: 192, min_size: 4 }];
const regions = [selection, { ...selection, x: 48 }, { ...selection, y: 64 }];
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1kAAAAASUVORK5CYII=";
const boundary = { execution: "crop-local", halo_pixels: 0, border_objects: "retained-with-clipped-measurements", full_image_equivalence: false, scientific_validation: "unvalidated-research-method" };
function recipe(region = selection, config = configurations[0]): ResearchRecipe {
  return { steps: [], segmentation: { method: "components", ...config, polarity: "bright", exclude_border: false }, measurement_channels: [region.c], gates: [], working_bytes: 64 * 1024 * 1024 };
}
// Full research_exploration._preview wire shape. Mock hash identities do not
// claim cryptographic verification; the engine owns seal/replay regressions.
function preview(region = selection, config = configurations[0], count = 2, currentSource = source) {
  const size = { count, measure_kind: "area", measure_unit: "pixel^2", total: count * 6, mean: count ? 6 : null, median: count ? 6 : null, min: count ? 6 : null, max: count ? 6 : null, border_object_count: 0 };
  const receipt = { schema: "loci.exploration-preview/v1" as const, source_id: currentSource.id, source_sha256: currentSource.sha256,
    selection: structuredClone(region), effective_recipe: recipe(region, config), recipe_sha256: "c".repeat(64),
    geometry: { axes: "YX", affine: [[1, 0, 0, region.x], [0, 1, 0, region.y], [0, 0, 1, 0], [0, 0, 0, 1]], unit: "pixel", frame: "image" },
    runtime: { engine: "test-engine", numpy: "test-numpy", scipy: "test-scipy", scikit_image: "test-skimage", requested_device: "auto", resolved_device: "cpu", backend: "numpy-scipy-cpu", fallback_reason: null, scientific_validation: "unvalidated-research-method" },
    boundary_policy: { ...boundary }, content_hashes: { image_array_sha256: "d".repeat(64), labels_array_sha256: "e".repeat(64), measurements_sha256: "f".repeat(64), image_png_sha256: "1".repeat(64), label_image_png_sha256: "2".repeat(64) },
    object_count: count, size_summary: size, receipt_sha256: "3".repeat(64) };
  return { preview: true, adopted: false, image: png, label_image: png, object_count: count, size_summary: size, receipt, receipt_json: JSON.stringify(receipt) };
}
function comparison() {
  const cells = regions.flatMap((region, region_index) => configurations.map((config, configuration_index) => ({ region_index, configuration_index, ...preview(region, config, configuration_index === 2 ? 0 : 2) })));
  const receipt = { schema: "loci.exploration-comparison/v1", source_id: source.id, source_sha256: source.sha256, regions: structuredClone(regions), configurations: structuredClone(configurations),
    cells: cells.map(({ region_index, configuration_index, receipt: binding }) => ({ region_index, configuration_index, receipt: binding })), boundary_policy: { ...boundary }, receipt_sha256: "4".repeat(64) };
  return { preview: true, adopted: false, cells, receipt, receipt_json: JSON.stringify(receipt), comparison: { id: "5".repeat(32), kind: "exploration", revision: 1, data: receipt } };
}
function adopted(region = selection) {
  const result: ResearchResult = { schema: "loci.research-result/v2", id: "6".repeat(32), kind: "segmentation", source_id: source.id, source_sha256: source.sha256,
    selection: structuredClone(region), revision_hash: "7".repeat(64), object_count: 2, created_at: "2026-10-18T00:00:00Z", review: { disposition: "unreviewed" } };
  return { result, measurements: [{ label: 1, measure: 6 }, { label: 2, measure: 6 }], receipt: preview(region).receipt };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((accept) => { resolve = accept; }); return { promise, resolve }; }
function job(id: string, operation: string, request: Record<string, unknown>, state: ResearchJob["state"] = "running"): ResearchJob {
  // research_jobs.submit_job binds exploration to the source and nests the
  // original operation request; adoption gets its source from the receipt.
  const receipt = (request.receipt ?? (typeof request.receipt_json === "string" ? JSON.parse(request.receipt_json) : undefined)) as { source_id?: string } | undefined;
  const normalized = { source_id: request.source_id ?? receipt?.source_id, task_request: structuredClone(request) };
  return { id, operation, request: normalized, state, request_key: id, request_hash: "8".repeat(64), created_at: "2026-10-18T00:00:00Z", updated_at: "2026-10-18T00:00:00Z", progress: 0, cancel_requested: false, result_ids: [], error: null };
}
function mount(execute = vi.fn<ResearchDesktopApi["execute"]>(async () => preview())) {
  const getSnapshot = vi.fn(async () => ({ jobs: [] as ResearchJob[] })), cancelJob = vi.fn(async (_id: string) => ({}));
  const api = { execute, getSnapshot: async () => {
    const value = await getSnapshot();
    return { ...value, jobs: value.jobs.map((item) => {
      if (!item.id.startsWith("own-")) return item;
      const submitted = execute.mock.calls.findLast(([operation, request]) => operation === item.operation && JSON.stringify(request) === JSON.stringify(item.request.task_request));
      return { ...item, request_key: (submitted?.[2] as { request_key?: string } | undefined)?.request_key ?? item.request_key };
    }) };
  }, cancelJob } as unknown as ResearchDesktopApi;
  const props = { api, source, selection, busy: false, onBusy: vi.fn(), onResult: vi.fn(async () => {}), onUse: vi.fn() };
  return { ...render(<GuidedExplorationPanel {...props} />), props, execute, getSnapshot, cancelJob };
}
function run() { fireEvent.click(screen.getByRole("button", { name: "Preview setting 1" })); }
async function shown() { await screen.findByRole("button", { name: "Measure region" }); }
function addRegions(view: ReturnType<typeof mount>) { for (const region of regions) { view.rerender(<GuidedExplorationPanel {...view.props} selection={region} />); fireEvent.click(screen.getByRole("button", { name: /Add current ROI/ })); } }
function compare() { fireEvent.click(screen.getByRole("button", { name: "Compare 3 regions × 3 settings" })); }

describe("guided exploration behavior", () => {
  it("links counts and listed regions both ways without invalidating unchanged comparison settings", async () => {
    const view = mount(vi.fn(async () => comparison()));
    const onSelection = vi.fn();
    const select = (next: ResearchSelection) =>
      view.rerender(<GuidedExplorationPanel {...view.props} selection={next} onSelection={onSelection} />);
    addRegions(view);
    select(regions[2]);
    compare();
    const table = await screen.findByRole("table", { name: "Object counts by region and setting" });
    const counts = within(table).getAllByRole("button");
    expect(counts[6]).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(counts[5]);
    expect(onSelection).toHaveBeenLastCalledWith(regions[1]);
    select(regions[1]);
    expect(counts[5]).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /Show region 1 at/ }));
    expect(onSelection).toHaveBeenLastCalledWith(regions[0]);
    select(regions[0]);
    expect(counts[2]).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("article")).toHaveAccessibleName("Comparison region 1 setting 3");
    expect(screen.getByRole("button", { name: "Measure region" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Use settings" }));
    expect(view.props.onUse).toHaveBeenCalledExactlyOnceWith(recipe(regions[0], configurations[2]), regions[0]);
    expect(view.execute).toHaveBeenCalledTimes(1);

    select({ ...selection, x: 104 });
    expect(screen.getByRole("button", { name: "Measure region" })).toBeDisabled();
    fireEvent.click(counts[4]);
    expect(onSelection).toHaveBeenCalledTimes(2);
    select(regions[1]);
    fireEvent.change(screen.getByLabelText("Setting 1 threshold"), { target: { value: "99" } });
    expect(screen.getByRole("button", { name: "Measure region" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Setting 1 threshold"), { target: { value: "64" } });
    expect(screen.getByRole("button", { name: "Measure region" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove comparison region 3" }));
    expect(screen.getByRole("button", { name: "Measure region" })).toBeDisabled();
  });

  it("keeps a one-setting preview tied to its own crop even in a comparison list", async () => {
    const view = mount();
    addRegions(view);
    view.rerender(<GuidedExplorationPanel {...view.props} />);
    run(); await shown();
    view.rerender(<GuidedExplorationPanel {...view.props} selection={regions[1]} />);
    expect(screen.getByRole("button", { name: "Measure region" })).toBeDisabled();
  });

  it("waits for a successful list before claiming no saved comparisons and retries in place", async () => {
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    const execute = vi.fn<ResearchDesktopApi["execute"]>().mockImplementationOnce(async () => {
      await blocked;
      throw new Error("Read failed");
    }).mockResolvedValue({ comparisons: [] });
    mount(execute);
    fireEvent.click(screen.getByText("Saved comparisons"));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("exploration_list", expect.anything()));
    const empty = "No comparisons saved for this image.";
    expect(screen.queryByText(empty)).toBeNull();
    expect(screen.getByText("Loading comparisons…")).toBeVisible();
    await act(async () => finish());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read saved comparisons");
    expect(screen.queryByText(empty)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry comparisons" }));
    expect(await screen.findByText(empty)).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("downloads exactly the chosen saved record without switching the live preview export", async () => {
    const saved = comparison().comparison;
    const item = { id: saved.id, updated_at: "2026-10-18T00:00:00Z", region_count: 3, configuration_count: 3, receipt_sha256: saved.data.receipt_sha256 };
    const json = JSON.stringify(saved, null, 1);
    const execute = vi.fn<ResearchDesktopApi["execute"]>(async operation => {
      if (operation === "exploration_list") return { comparisons: [item] };
      if (operation === "exploration_get") return { comparison: saved, comparison_json: json };
      return preview();
    });
    mount(execute); run(); await shown();
    fireEvent.click(screen.getByText("Saved comparisons"));
    const button = await screen.findByRole("button", { name: "Download JSON for comparison 44444444" });
    const blobs: Blob[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL(blob: Blob) { blobs.push(blob); return "blob:test"; }
      static revokeObjectURL() {}
    });
    try {
      fireEvent.click(button);
      await waitFor(() => expect(blobs).toHaveLength(1));
      fireEvent.click(screen.getByRole("button", { name: "Download preview record" }));
      const read = (blob: Blob) => new Promise<string>(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result)); reader.readAsText(blob);
      });
      expect(await Promise.all(blobs.map(read))).toEqual([json, preview().receipt_json]);
      const wrongDigest = { ...saved, data: { ...saved.data, receipt_sha256: "7".repeat(64) } };
      execute.mockResolvedValueOnce({ comparison: wrongDigest, comparison_json: JSON.stringify(wrongDigest) });
      fireEvent.click(button);
      expect(await screen.findByRole("alert")).toHaveTextContent("no longer matches");
      expect(click).toHaveBeenCalledTimes(2);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    } finally { vi.unstubAllGlobals(); click.mockRestore(); }
  });
  it("edits the viewer's one-based planes and zero-based origins without shifting the region", () => {
    const view = mount(), onSelection = vi.fn();
    view.rerender(<GuidedExplorationPanel {...view.props} onSelection={onSelection} />);
    const field = (key: string) => screen.getByLabelText(`Exploration ROI ${key}`);
    for (const [key, value] of [["x", 8], ["y", 16], ["c", 3], ["t", 2], ["z", 2]] as const) {
      expect(field(key)).toHaveValue(String(value));
      fireEvent.change(field(key), { target: { value: "1" } });
      fireEvent.blur(field(key));
      expect(onSelection).toHaveBeenLastCalledWith({ ...selection, [key]: key === "x" || key === "y" ? 1 : 0 });
    }
    fireEvent.change(field("width"), { target: { value: "249" } });
    fireEvent.blur(field("width"));
    expect(onSelection).toHaveBeenCalledTimes(5);
    expect(screen.getByRole("button", { name: "Preview setting 1" })).toBeDisabled();
    fireEvent.keyDown(field("width"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Preview setting 1" })).toBeEnabled();
    const plane = { ...source, metadata: { ...source.metadata, dimensions: { x: 256, y: 256, t: 1, z: 1, c: 1 } } };
    view.rerender(<GuidedExplorationPanel {...view.props} source={plane} selection={{ ...selection, c: 0, z: 0, t: 0 }} onSelection={onSelection} />);
    expect(screen.queryByLabelText(/Exploration ROI [czt]$/)).not.toBeInTheDocument();
  });
  it("compares the current crop directly and preserves decimals and exponent drafts", async () => {
    const output = comparison();
    output.cells = output.cells.slice(0, 3);
    output.receipt.cells = output.receipt.cells.slice(0, 3);
    output.receipt.regions = [selection];
    output.receipt_json = JSON.stringify(output.receipt);
    const view = mount(vi.fn(async () => output));
    const threshold = screen.getByLabelText("Setting 1 threshold");
    const button = screen.getByRole("button", { name: "Compare 1 region × 3 settings" });
    for (const text of ["6.", "6.4", "6.4e", "6.4e+", "6.4e+1"]) {
      fireEvent.change(threshold, { target: { value: text } });
      expect(threshold).toHaveValue(text);
      expect(button).toHaveProperty("disabled", !Number.isFinite(Number(text)));
    }
    fireEvent.click(button);
    const table = await screen.findByRole("table", { name: "Object counts by region and setting" });
    expect(within(table).getAllByRole("button")).toHaveLength(3);
    expect(view.execute).toHaveBeenCalledWith("exploration_compare", { source_id: source.id, source_sha256: source.sha256, regions: [selection], configurations }, expect.anything());
    fireEvent.change(threshold, { target: { value: "128" } });
    expect(button).toBeDisabled();
    expect(screen.getByText(/three distinct settings/)).toBeVisible();
  });
  it("takes the researcher back to the added plane before comparing", () => {
    const view = mount(), onSelection = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: /Add current ROI/ }));
    view.rerender(<GuidedExplorationPanel {...view.props} onSelection={onSelection} selection={{ ...selection, c: 1 }} />);
    expect(screen.getByRole("button", { name: /Compare 1 region/ })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("channel 3, Z 2, T 2");
    fireEvent.click(screen.getByRole("button", { name: /Show region 1/ }));
    expect(onSelection).toHaveBeenCalledWith(selection);
    expect(view.execute).not.toHaveBeenCalled();
  });
  it("binds preview to explicit source/hash/CZT/ROI without saving a workflow or adopting", async () => {
    const view = mount(), original = structuredClone({ source, selection }); run(); await shown();
    expect(view.execute).toHaveBeenCalledExactlyOnceWith("exploration_preview", { source_id: source.id, source_sha256: source.sha256, selection, threshold: 64, min_size: 4 }, { request_key: expect.stringMatching(/^exploration:/) });
    expect(view.props.onResult).not.toHaveBeenCalled(); expect(view.props.onUse).not.toHaveBeenCalled(); expect({ source, selection }).toEqual(original);
    expect(screen.getByText(/Preview only/)).toBeInTheDocument();
  });
  it.each(["c", "z", "t", "x", "level"] as const)("discards a pending preview when selection %s changes", async (field) => {
    const pending = deferred<ReturnType<typeof preview>>(), view = mount(vi.fn(async () => pending.promise)); run();
    view.rerender(<GuidedExplorationPanel {...view.props} selection={{ ...selection, [field]: selection[field] + 1 }} />);
    await act(async () => pending.resolve(preview())); expect(screen.queryByRole("button", { name: "Measure region" })).not.toBeInTheDocument(); expect(view.props.onResult).not.toHaveBeenCalled();
  });
  it.each(["id", "sha256"] as const)("discards a pending preview after source %s changes", async (field) => {
    const pending = deferred<ReturnType<typeof preview>>(), view = mount(vi.fn(async () => pending.promise)); run();
    view.rerender(<GuidedExplorationPanel {...view.props} source={{ ...source, [field]: "9".repeat(field === "id" ? 32 : 64) }} />);
    await act(async () => pending.resolve(preview())); expect(screen.queryByRole("button", { name: "Measure region" })).not.toBeInTheDocument(); expect(view.props.onResult).not.toHaveBeenCalled();
  });
  it("retains a valid zero-object preview and an undefined mean", async () => {
    const view = mount(vi.fn(async () => preview(selection, configurations[0], 0))); run(); await shown();
    expect(screen.getByRole("article")).toHaveTextContent(/0 objects, mean — px²/); expect(screen.getByRole("button", { name: "Measure region" })).toBeEnabled(); expect(view.props.onResult).not.toHaveBeenCalled();
  });
  it.each(["", " ", "NaN", "Infinity", "unfinished"])("blocks invalid threshold %j until Escape restores the applied value", (value) => {
    const view = mount(), input = screen.getByLabelText("Setting 1 threshold"); fireEvent.change(input, { target: { value } });
    expect(input).toHaveValue(value); expect(input).toHaveAttribute("aria-invalid", "true"); expect(screen.getByRole("button", { name: "Preview setting 1" })).toBeDisabled(); run(); expect(view.execute).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" }); expect(input).toHaveValue("64"); expect(input).toHaveAttribute("aria-invalid", "false"); expect(screen.getByRole("button", { name: "Preview setting 1" })).toBeEnabled();
  });
  it.each(["", "0", "-1", "NaN", "Infinity"])("blocks invalid minimum-area %j until Escape restores it", (value) => {
    const view = mount(), input = screen.getByLabelText("Setting 1 minimum area"); fireEvent.change(input, { target: { value } }); expect(input).toHaveValue(value);
    expect(screen.getByRole("button", { name: "Preview setting 1" })).toBeDisabled(); run(); expect(view.execute).not.toHaveBeenCalled(); fireEvent.keyDown(input, { key: "Escape" }); expect(input).toHaveValue("4"); expect(screen.getByRole("button", { name: "Preview setting 1" })).toBeEnabled();
  });
  it("accepts a positive fractional physical area without coercing to whole pixels", async () => {
    const view = mount(vi.fn(async () => preview(selection, { threshold: 64, min_size: 0.75 })));
    fireEvent.change(screen.getByLabelText("Setting 1 minimum area"), { target: { value: "0.75" } }); run(); await shown();
    expect(view.execute).toHaveBeenCalledExactlyOnceWith("exploration_preview", { source_id: source.id, source_sha256: source.sha256, selection, threshold: 64, min_size: 0.75 }, { request_key: expect.stringMatching(/^exploration:/) });
  });
  it("adopts only the exact receipt and reports a result with matching source and selection", async () => {
    const cell = preview(), output = adopted(), view = mount(vi.fn(async (operation) => operation === "exploration_run" ? output : cell)); run(); await shown();
    fireEvent.click(screen.getByRole("button", { name: "Measure region" })); await waitFor(() => expect(view.props.onResult).toHaveBeenCalledExactlyOnceWith(output.result, output.measurements));
    expect(view.execute).toHaveBeenNthCalledWith(2, "exploration_run", { receipt_json: cell.receipt_json }, { request_key: expect.stringMatching(/^exploration:/) });
  });
  it.each(["source_id", "source_sha256", "selection"] as const)("rejects adopted result with mismatched %s", async (field) => {
    const output = adopted(); if (field === "selection") output.result.selection = { ...selection, c: 0 }; else output.result[field] = "0".repeat(field === "source_id" ? 32 : 64);
    const view = mount(vi.fn(async (operation) => operation === "exploration_run" ? output : preview())); run(); await shown(); fireEvent.click(screen.getByRole("button", { name: "Measure region" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/does not match the preview region/); expect(view.props.onResult).not.toHaveBeenCalled();
  });
  it("binds a 3×3 comparison in region-major order and uses only the selected configuration", async () => {
    const view = mount(vi.fn(async () => comparison())); addRegions(view); compare(); const table = await screen.findByRole("table", { name: "Object counts by region and setting" });
    expect(view.execute).toHaveBeenCalledExactlyOnceWith("exploration_compare", { source_id: source.id, source_sha256: source.sha256, regions, configurations }, { request_key: expect.stringMatching(/^exploration:/) });
    const counts = within(table).getAllByRole("button");
    expect(counts.map(button => button.getAttribute("aria-label"))).toEqual(
      regions.flatMap((_, r) => configurations.map((_, c) => `Region ${r + 1} setting ${c + 1}, ${c === 2 ? 0 : 2} objects`)));
    for (const [i, button] of counts.entries()) {
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
      const article = screen.getByRole("article");
      expect(article).toHaveAccessibleName(`Comparison region ${Math.floor(i / 3) + 1} setting ${i % 3 + 1}`);
      expect(article).toHaveTextContent(`Threshold ${configurations[i % 3].threshold},`);
    }
    fireEvent.click(counts[5]);
    fireEvent.click(within(screen.getByRole("article")).getByRole("button", { name: "Use settings" })); expect(view.props.onUse).toHaveBeenCalledExactlyOnceWith(recipe(regions[1], configurations[2]), regions[1]); expect(view.props.onResult).not.toHaveBeenCalled();
  });
  it.each(["preview", "record"])("refuses inconsistent %s data in a shared comparison row", async kind => {
    const output = comparison();
    if (kind === "preview") output.cells[1].image += "wrong";
    else {
      output.receipt.cells[2].receipt = output.cells[1].receipt;
      output.receipt_json = JSON.stringify(output.receipt);
    }
    const view = mount(vi.fn(async () => output)); addRegions(view); compare();
    expect(await screen.findByRole("alert")).toHaveTextContent(/different source previews|differs from the displayed/);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
  it("disables adoption and use-settings after ROI or configuration changes", async () => {
    const view = mount(); run(); await shown(); view.rerender(<GuidedExplorationPanel {...view.props} selection={{ ...selection, x: 48 }} />);
    expect(screen.getByRole("button", { name: "Measure region" })).toBeDisabled(); expect(screen.getByRole("button", { name: "Use settings" })).toBeDisabled();
    view.rerender(<GuidedExplorationPanel {...view.props} />); fireEvent.change(screen.getByLabelText("Setting 1 threshold"), { target: { value: "100" } }); expect(screen.getByRole("button", { name: "Measure region" })).toBeDisabled(); expect(screen.getByText(/Previous preview/)).toBeInTheDocument();
  });
  it.each(["missing-cell", "wrong-order", "wrong-source", "wrong-region", "wrong-count"])("rejects malformed comparison %s", async (kind) => {
    const output = comparison(); if (kind === "missing-cell") output.cells.pop(); if (kind === "wrong-order") [output.cells[0], output.cells[1]] = [output.cells[1], output.cells[0]];
    if (kind === "wrong-source") output.cells[8].receipt.source_sha256 = "0".repeat(64); if (kind === "wrong-region") output.cells[8].receipt.selection.x++; if (kind === "wrong-count") output.cells[8].object_count++;
    const view = mount(vi.fn(async () => output)); addRegions(view); compare(); await screen.findByRole("alert"); expect(screen.queryByRole("article")).not.toBeInTheDocument(); expect(view.props.onResult).not.toHaveBeenCalled();
  });
  it("rejects a preview whose effective recipe does not match the requested settings", async () => {
    const cell = preview(); cell.receipt.effective_recipe = recipe(selection, configurations[1]); const view = mount(vi.fn(async () => cell)); run();
    expect(await screen.findByRole("alert")).toBeInTheDocument(); expect(screen.queryByRole("article")).not.toBeInTheDocument(); expect(view.props.onResult).not.toHaveBeenCalled();
  });
  it.each(["nonfinite-affine", "wrong-unit", "negative-area", "nonfinite-mean", "empty-mean"])("rejects a preview with invalid geometry/size semantics: %s", async (kind) => {
    const cell = preview(selection, configurations[0], kind === "empty-mean" ? 0 : 2);
    if (kind === "nonfinite-affine") cell.receipt.geometry.affine[0][0] = Number.POSITIVE_INFINITY;
    if (kind === "wrong-unit") cell.size_summary.measure_unit = "mm^2";
    if (kind === "negative-area") cell.size_summary.total = -1;
    if (kind === "nonfinite-mean") cell.size_summary.mean = Number.NaN;
    if (kind === "empty-mean") cell.size_summary.mean = 0;
    const view = mount(vi.fn(async () => cell)); run();
    expect(await screen.findByRole("alert")).toBeInTheDocument(); expect(screen.queryByRole("article")).not.toBeInTheDocument(); expect(view.props.onResult).not.toHaveBeenCalled();
  });
  it.each(["configuration", "compact-regions", "compact-settings", "geometry"])("rejects inconsistent comparison receipt %s", async (kind) => {
    const output = comparison();
    if (kind === "configuration") output.cells[8].receipt.effective_recipe = recipe(regions[2], configurations[0]);
    if (kind === "compact-regions") output.receipt.regions[2].x++;
    if (kind === "compact-settings") output.receipt.configurations[2].threshold++;
    if (kind === "geometry") output.cells[8].receipt.geometry.axes = "ZYX";
    const view = mount(vi.fn(async () => output)); addRegions(view); compare();
    expect(await screen.findByRole("alert")).toBeInTheDocument(); expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
  it("cancels only the job for this exact pending request, then discards its output", async () => {
    const pending = deferred<ReturnType<typeof preview>>(), view = mount(vi.fn(async () => pending.promise));
    const request = { source_id: source.id, source_sha256: source.sha256, selection, ...configurations[0] };
    view.getSnapshot.mockResolvedValue({ jobs: [job("wrong-sha", "exploration_preview", { ...request, source_sha256: "0".repeat(64) }), job("wrong-roi", "exploration_preview", { ...request, selection: { ...selection, c: 0 } }), job("wrong-setting", "exploration_preview", { ...request, threshold: 128 }), job("other-operation", "exploration_compare", request), job("finished", "exploration_preview", request, "succeeded"), job("own-job", "exploration_preview", request)] });
    run(); fireEvent.click(await screen.findByRole("button", { name: "Cancel exploration" })); await waitFor(() => expect(view.cancelJob).toHaveBeenCalledExactlyOnceWith("own-job"));
    await act(async () => pending.resolve(preview())); expect(screen.queryByRole("button", { name: "Measure region" })).not.toBeInTheDocument();
  });
  it("does not cancel a different exploration when this request has no running job", async () => {
    const pending = deferred<ReturnType<typeof preview>>(), view = mount(vi.fn(async () => pending.promise));
    view.getSnapshot.mockResolvedValue({ jobs: [job("another", "exploration_preview", { source_id: source.id, source_sha256: source.sha256, selection: { ...selection, x: 48 }, ...configurations[0] })] });
    run(); fireEvent.click(await screen.findByRole("button", { name: "Cancel exploration" })); await waitFor(() => expect(view.getSnapshot).toHaveBeenCalledOnce()); await act(async () => pending.resolve(preview()));
    expect(view.cancelJob).not.toHaveBeenCalled(); expect(screen.queryByRole("button", { name: "Measure region" })).not.toBeInTheDocument();
  });
  it("cancels adoption by its exact receipt request and does not publish a late result", async () => {
    const pending = deferred<ReturnType<typeof adopted>>(), cell = preview();
    const view = mount(vi.fn(async (operation) => operation === "exploration_run" ? pending.promise : cell)); run(); await shown();
    view.getSnapshot.mockResolvedValue({ jobs: [job("own-adoption", "exploration_run", { receipt_json: cell.receipt_json })] });
    fireEvent.click(screen.getByRole("button", { name: "Measure region" })); fireEvent.click(await screen.findByRole("button", { name: "Cancel exploration" }));
    await waitFor(() => expect(view.cancelJob).toHaveBeenCalledExactlyOnceWith("own-adoption")); await act(async () => pending.resolve(adopted())); expect(view.props.onResult).not.toHaveBeenCalled();
  });
});

it("opens the complete comparison with keyboard focus and restores focus on Escape", async () => {
  const view = mount(vi.fn(async () => comparison())); addRegions(view); compare();
  await screen.findAllByRole("article");
  const enlarge = screen.getByRole("button", { name: "Enlarge parameter comparison" }); enlarge.focus(); fireEvent.click(enlarge);
  const dialog = screen.getByRole("dialog", { name: "Parameter comparison" });
  const cells = within(dialog).getAllByRole("article");
  expect(cells.map(cell => cell.getAttribute("aria-label"))).toEqual(
    regions.flatMap((_, r) => configurations.map((_, c) => `Comparison region ${r + 1} setting ${c + 1}`)));
  expect(within(dialog).getAllByRole("img", { name: /raw channel preview/ })).toHaveLength(3);
  expect(within(dialog).getAllByRole("img", { name: "Object labels over image" })).toHaveLength(9);
  expect(within(dialog).getByRole("button", { name: "Close parameter comparison" })).toHaveFocus();
  expect(within(dialog).getAllByText(/Threshold 128/)).toHaveLength(3);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Parameter comparison" })).not.toBeInTheDocument();
  expect(enlarge).toHaveFocus();
});

it("retains the original comparison plane while a changed scope disables adoption", async () => {
  const view = mount(vi.fn(async () => comparison())); addRegions(view); compare(); await screen.findAllByRole("article");
  fireEvent.click(screen.getByRole("button", { name: "Enlarge parameter comparison" }));
  view.rerender(<GuidedExplorationPanel {...view.props} selection={{ ...selection, c: 0, z: 0, t: 0 }} />);
  const dialog = screen.getByRole("dialog", { name: "Parameter comparison" });
  expect(within(dialog).getByText(/C 3 \/ Z 2 \/ T 2/)).toBeInTheDocument();
  expect(within(dialog).getByRole("status")).toHaveTextContent(/Close and compare again/);
  for (const button of within(dialog).getAllByRole("button", { name: "Measure region" })) expect(button).toBeDisabled();
});


it("automatically cancels the exact owned request when navigation makes it obsolete", async () => {
  const pending = deferred<ReturnType<typeof preview>>(), view = mount(vi.fn(async () => pending.promise));
  const request = { source_id: source.id, source_sha256: source.sha256, selection, ...configurations[0] };
  view.getSnapshot.mockResolvedValue({ jobs: [job("another-identical-task", "exploration_preview", request), job("own-navigation-task", "exploration_preview", request)] });
  run();
  view.rerender(<GuidedExplorationPanel {...view.props} selection={{ ...selection, z: 0 }} />);
  await waitFor(() => expect(view.cancelJob).toHaveBeenCalledExactlyOnceWith("own-navigation-task"));
  await act(async () => pending.resolve(preview()));
  expect(screen.queryByRole("button", { name: "Measure region" })).not.toBeInTheDocument();
});


it("forwards the original sealed JSON text without rewriting integral float spellings", async () => {
  const cell = preview();
  cell.receipt_json = cell.receipt_json.replace('"threshold":64', '"threshold":64.0');
  const view = mount(vi.fn(async operation => operation === "exploration_run" ? adopted() : cell));
  run(); await shown(); fireEvent.click(screen.getByRole("button", { name: "Measure region" }));
  await waitFor(() => expect(view.props.onResult).toHaveBeenCalledOnce());
  expect(view.execute).toHaveBeenNthCalledWith(2, "exploration_run", { receipt_json: cell.receipt_json }, { request_key: expect.stringMatching(/^exploration:/) });
});
