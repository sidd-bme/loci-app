// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSource } from "../shared/research-contracts";
import { histologyViews, specialist, specialistDownloadArtifact } from "../shared/specialists";
import { checkScoreArea, estimateContrast, IntensityResultControls } from "./CarePlanariaControls";
import { useZooTransfer } from "./model-zoo/ZooSetup";
import { SpecialistPanel } from "./SpecialistPanel";

afterEach(cleanup);

const ids = ["stardist-2d-versatile-he", "instanseg-brightfield-nuclei"] as const;
const selection = { x: 256, y: 256, width: 512, height: 512, t: 0, z: 0, c: 0, level: 0 };
const source = {
  id: "1".repeat(32), sha256: "2".repeat(64), source_kind: "native", metadata: {
    selected_series: 0, axes: "TCZYXS", sample_semantics: "RGBA", channel_dtypes: ["uint8"],
    levels: [{ index: 0, dimensions: { x: 1024, y: 1024, t: 2, z: 1, c: 1, s: 4 },
      calibration: { axes: "YX", spacing: [0.25, 0.25], unit: "µm" } }],
  },
} as ResearchSource;

function Host(props: Omit<React.ComponentProps<typeof SpecialistPanel>, "transfer">) {
  return <SpecialistPanel {...props} transfer={useZooTransfer()}/>;
}

it("lets the researcher pick a model before inspecting any installation", () => {
  const specialistStatus = vi.fn(), onDetails = vi.fn(), onModel = vi.fn();
  const api = { specialistStatus } as unknown as ResearchDesktopApi;
  render(<Host {...{ id: undefined, source, api, selection, projection: "plane", drawing: false, busy: false,
    onModel, onCancel: vi.fn(), onDetails, onRegion: vi.fn(), onDraw: vi.fn(), onRun: vi.fn() }}/>);
  const picker = screen.getByRole("combobox", { name: "Model" });
  expect(picker).toHaveDisplayValue("Choose a model…");
  expect(specialistStatus).not.toHaveBeenCalled();
  expect(screen.queryByText("Band contrast")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Browse Model Zoo…" }));
  expect(onDetails).toHaveBeenCalledOnce();
  fireEvent.change(picker, { target: { value: "em-mito-3d" } });
  expect(onModel).toHaveBeenCalledWith("em-mito-3d");
});

it.each(ids)("sets up %s only on request and binds H&E to this source and frame", async id => {
  const m = specialist(id);
  expect(specialistDownloadArtifact(id)).toEqual({ id, url: m.url, sha256: m.sha256,
    sizeBytes: m.size_bytes, redirectOrigins: ["https://release-assets.githubusercontent.com"] });
  expect(new URL(m.url).origin).toBe("https://github.com");
  let ready = false;
  const status = async () => ({ model_id: id, sha256: m.sha256, size_bytes: m.size_bytes,
    model_ready: ready, runtime_ready: true, platform_supported: true, ready });
  const setupSpecialist = vi.fn(async () => { ready = true; return status(); });
  const api = { specialistStatus: status, setupSpecialist, cancelSpecialistDownload: vi.fn() } as unknown as ResearchDesktopApi;
  const props = { id, source, api, selection, projection: "plane" as const, drawing: false, busy: false, onModel: vi.fn(),
    onCancel: vi.fn(), onDetails: vi.fn(), onRegion: vi.fn(), onDraw: vi.fn(), onRun: vi.fn() };
  const { rerender } = render(<Host {...props}/>);
  const download = await screen.findByRole("button", { name: "Download model" });
  expect(setupSpecialist).not.toHaveBeenCalled();
  fireEvent.click(download);
  const run = await screen.findByRole("button", { name: "Find nuclei" });
  expect(setupSpecialist).toHaveBeenCalledExactlyOnceWith(id);
  expect(run).toBeDisabled();
  expect(screen.getByText("Original RGB, frame 1")).toBeVisible();
  const declare = screen.getByRole("combobox", { name: "Preparation from acquisition records" });
  fireEvent.change(declare, { target: { value: "hematoxylin-eosin" } });
  expect(props.onRun).not.toHaveBeenCalled();
  expect(run).toBeEnabled();
  fireEvent.click(run);
  expect(props.onRun).toHaveBeenCalledExactlyOnceWith({ model_id: id, source_id: source.id, source_sha256: source.sha256,
    series: 0, selection, declared_stain: "hematoxylin-eosin", invert: false }, expect.stringMatching(/^specialist-run:/));
  await waitFor(() => expect(run).toBeEnabled());
  rerender(<Host {...props} selection={{ ...selection, t: 1 }}/>);
  expect(declare).toHaveValue("");
  expect(run).toBeDisabled();
  rerender(<Host {...props} source={{ ...source, sha256: "a".repeat(64) }}/>);
  expect(run).toBeDisabled();
  rerender(<Host {...props} projection="max"/>);
  expect(screen.getByText(/single RGB plane/)).toBeVisible();
  expect(run).toBeDisabled();
  const level = source.metadata.levels![0];
  rerender(<Host {...props} source={{ ...source, metadata: { ...source.metadata, levels: [{ ...level, calibration: null }] } }}/>);
  expect(screen.getByText(/calibrated X and Y/)).toBeVisible();
  expect(screen.queryByLabelText("Preparation from acquisition records")).toBeNull();
  expect(run).toBeDisabled();
});

it.each([
  ["enteric-hu-v4-1", "Hu channel in a gut wholemount", "enteric-hu", "Outline Hu-positive somata"],
  ["subcell-3d", "Tagged structure channel", "tagged-fluorescence", "Map tagged structure"],
] as const)("requires the researcher to choose the actual channel for %s", async (id, label, specimen, action) => {
  const m = specialist(id), volume = id === "subcell-3d";
  const api = { specialistStatus: async () => ({ model_id: id, sha256: m.sha256, size_bytes: m.size_bytes,
    model_ready: true, runtime_ready: true, platform_supported: true, ready: true }) } as unknown as ResearchDesktopApi;
  const level = { index: 0, dimensions: { x: 256, y: 256, t: 1, z: 32, c: 2, s: 1 },
    calibration: { axes: "ZYX", unit: "µm", spacing: [0.3, 0.1635, 0.1635] } };
  const input = { ...source, metadata: { ...source.metadata, axes: "TCZYX", sample_semantics: "none",
    levels: [level], channel_names: ["DAPI", "Second channel"], channel_dtypes: ["uint16", "<u2"] } } as ResearchSource;
  const region = { ...selection, x: 0, y: 0, width: 128, height: 128, ...(volume && { z_stop: 32 }) };
  const props = { id, source: input, api, selection: region, projection: "plane" as const, drawing: false,
    busy: false, onModel: vi.fn(), onCancel: vi.fn(), onDetails: vi.fn(), onRegion: vi.fn(), onDraw: vi.fn(), onRun: vi.fn() };
  const { rerender } = render(<Host {...props}/>);
  const run = await screen.findByRole("button", {name: action});
  const picker = screen.getByRole("combobox", { name: label });
  expect(picker).toHaveValue("");
  expect(run).toBeDisabled();
  fireEvent.change(picker, {target: { value: "1" }});
  const selected = { ...region, c: 1 };
  expect(props.onRegion).toHaveBeenCalledExactlyOnceWith(selected);
  expect(run).toBeDisabled(); // The workbench has not changed channel yet.
  rerender(<Host {...props} selection={selected}/>);
  expect(run).toBeEnabled();
  fireEvent.click(run);
  expect(props.onRun).toHaveBeenCalledExactlyOnceWith({ source_id: input.id, source_sha256: input.sha256,
    model_id: id, declared_specimen: specimen, invert: false, selection: selected, series: 0 }, expect.any(String));
  await waitFor(() => expect(run).toBeEnabled());
  rerender(<Host {...props}/>);
  expect(run).toBeDisabled();
  if (volume) {
    rerender(<Host {...props} selection={selected} source={{...input, metadata: { ...input.metadata,
      levels: [{...level, calibration: null}] }}}/>);
    expect(screen.getByText(/calibrated X, Y and Z/)).toBeVisible();
    expect(run).toBeDisabled();
  }
});

it.each([
  ["root-foundation-mobilesam", "rhizotron-roots", "Map roots"],
  ["cocomasld-psr-tissue", "liver-psr-40x", "Map tissue"],
  ["cocomasld-psr-collagen", "liver-psr-40x", "Map collagen"],
] as const)("binds %s to an explicit RGB preparation and the original field", async (id, specimen, action) => {
  const m = specialist(id);
  const api = { specialistStatus: async () => ({ model_id: id, sha256: m.sha256, size_bytes: m.size_bytes,
    model_ready: true, runtime_ready: true, platform_supported: true, ready: true }) } as unknown as ResearchDesktopApi;
  const input = structuredClone(source);
  input.metadata.sample_semantics = "RGB";
  input.metadata.levels![0].dimensions.s = 3;
  const props = { id, api, source: input, selection, projection: "plane" as const, drawing: false,
    busy: false, onModel: vi.fn(), onCancel: vi.fn(), onDetails: vi.fn(), onRegion: vi.fn(), onDraw: vi.fn(), onRun: vi.fn() };
  const { rerender } = render(<Host {...props}/>);
  const run = await screen.findByRole("button", { name: action });
  expect(run).toBeDisabled();
  const picker = screen.getByRole("combobox", { name: "Preparation from acquisition records" });
  expect(picker).toHaveValue("");
  fireEvent.change(picker, { target: { value: specimen } });
  let region = selection;
  if (m.family === "roots") {
    expect(run).toBeDisabled();
    expect(screen.queryByRole("button", {name: "Draw region"})).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "Use full field"}));
    region = { ...selection, x: 0, y: 0, width: 1024, height: 1024 };
    expect(props.onRegion).toHaveBeenCalledExactlyOnceWith(region);
    rerender(<Host {...props} selection={region}/>);
  } else {
    expect(screen.getByText(/before slide masking/)).toBeVisible();
  }
  expect(run).toBeEnabled();
  fireEvent.click(run);
  expect(props.onRun).toHaveBeenCalledExactlyOnceWith({ source_id: input.id, source_sha256: input.sha256,
    model_id: id, declared_specimen: specimen, invert: false, selection: region, series: 0 }, expect.any(String));
  await waitFor(() => expect(run).toBeEnabled());
  rerender(<Host {...props} selection={{...region, t: 1}}/>);
  expect(picker).toHaveValue("");
  expect(run).toBeDisabled();
  rerender(<Host {...props} source={source}/>);
  expect(screen.getByText(/three samples/)).toBeVisible();
  expect(run).toBeDisabled();
});

it("binds the score area to one complete native field and keeps measurements separate", () => {
  const unit = "unitless score";
  const result: ResearchResult = {
    id: "e".repeat(32), revision_hash: "d".repeat(64), kind: "specialist-maps-2d",
    created_at: "2026-12-27", source_id: source.id, object_count: 0,
    selection: { ...selection, width: 2452, height: 2056, x: 0, y: 0 },
    specialist: { model_id: "scratch-unet-v3-seed42", sha256: "d".repeat(64), invert: false },
    intensity_layers: { image: { role: "scratch gap score", unit, measured: false },
      raw: { role: "original", unit: "as supplied", measured: true } },
  };
  const levels = [{score: .5, pixels: 1686031}, {score: .65, pixels: 1681780}];
  const values = { operator: ">", total_px: 5041312, levels };
  const payload = { unit, field: "image", measured: false, score_area: values };
  const area = checkScoreArea(payload, result);
  const props = { result, area, index: 0, onChange: vi.fn() };
  const view = render(<IntensityResultControls {...props} field="image"/>);
  expect(screen.getByText("Score > 0.50")).toBeVisible();
  expect(screen.getByText("33.44%")).toBeVisible();
  expect(screen.getByText("33.36%")).toBeVisible();
  view.rerender(<IntensityResultControls {...props} field="raw"/>);
  expect(screen.queryByText("33.44%")).toBeNull();
  expect(screen.getByText("Measured detector values")).toBeVisible();
  for (const change of [
    { operator: ">=" }, { total_px: 2452 }, { levels: [] },
    { levels: [levels[0], { score: .65, pixels: 1686032 }] },
    { levels: [levels[0], { score: .6, pixels: 1 }] },
    { levels: [levels[0], { score: .65, pixels: -1 }] },
  ]) expect(() => checkScoreArea({ ...payload, score_area: { ...values, ...change } }, result)).toThrow(/area counts/);
  expect(() => checkScoreArea({ ...payload, measured: true }, result)).toThrow(/area counts/);
  expect(() => checkScoreArea({ ...payload, field: "raw" }, result)).toThrow(/area counts/);
});

it("shows signed estimate bounds, offers the full range and leaves raw data outside contrast toggling", async () => {
  const unit = "estimated component intensity";
  const result: ResearchResult = { id: "c".repeat(32), source_id: source.id, created_at: "2026-12-27T00:00:00Z",
    revision_hash: "d".repeat(64), object_count: 0, kind: "specialist-restoration-2d", selection,
    specialist: { model_id: "scsplit-htt24", sha256: "e".repeat(64), invert: false, declared_specimen: "ferret-grasp65-sox2" },
    intensity_layers: { image: { role: "Golgi estimate", unit, measured: false },
      raw: { role: "original", unit: "as supplied", measured: true } } };
  const auto = estimateContrast({ unit, display: { low: -52.75, high: 2769, auto_algorithm: "estimate-p0.5-p99.5" } });
  const full = estimateContrast({ unit, display: { low: -4233, high: 3312, auto_algorithm: "selected-plane-min-max" } });
  const onChange = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(<IntensityResultControls result={result} field="image" index={0} contrast={auto} onChange={onChange}/>);
  const control = screen.getByRole("combobox", { name: "Estimate contrast" });
  expect(control).toHaveDisplayValue("Auto");
  expect(control).toHaveAccessibleDescription(/-52.75 to 2769/);
  fireEvent.change(control, { target: { value: "full" } });
  await waitFor(() => expect(control).toBeEnabled());
  expect(onChange).toHaveBeenLastCalledWith("image", 0, true);
  rerender(<IntensityResultControls result={result} field="image" index={0} contrast={full} onChange={onChange}/>);
  expect(control).toHaveDisplayValue("Full range");
  expect(control).toHaveAccessibleDescription(/-4233 to 3312/);
  fireEvent.change(control, { target: { value: "auto" } });
  await waitFor(() => expect(control).toBeEnabled());
  expect(onChange).toHaveBeenLastCalledWith("image", 0);
  rerender(<IntensityResultControls result={result} field="raw" index={0} onChange={onChange}/>);
  expect(screen.queryByLabelText("Estimate contrast")).toBeNull();
  expect(estimateContrast({ unit: "as supplied" })).toBeUndefined();
  for (const bad of [undefined, { low: 1, high: 0 }, { low: NaN, high: 1 }, { low: 0, high: 1, auto_algorithm: "other" }])
    expect(() => estimateContrast({ unit, display: bad })).toThrow("valid display range");
});

it("offers the saved RGB field, individual samples and the registered mask without scalar measurements", async () => {
  const result = { kind: "specialist-histology-2d", selection,
    specialist: { model_id: ids[0], declared_stain: "hematoxylin-eosin" } } as ResearchResult;
  const onChange = vi.fn().mockResolvedValue(undefined);
  render(<IntensityResultControls result={result} field="image" index={0} onChange={onChange}/>);
  const control = screen.getByRole("combobox", { name: "H&E result layer" });
  expect(control).toHaveDisplayValue("Nuclear candidates on RGB");
  expect(screen.getAllByRole("option").map(o => o.textContent)).toEqual(Object.values(histologyViews));
  for (const field of ["rgb", "red", "green", "blue"]) {
    fireEvent.change(control, { target: { value: field } });
    await waitFor(() => expect(control).toBeEnabled());
    expect(onChange).toHaveBeenLastCalledWith(field, 0);
  }
});
