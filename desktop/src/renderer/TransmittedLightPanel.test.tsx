// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { TransmittedLightPanel } from "./TransmittedLightPanel";

afterEach(cleanup);

const source: ResearchSource = {
  id: "a".repeat(32), name: "Field", sha256: "b".repeat(64), source_kind: "native",
  metadata: { dimensions: { t: 2, z: 3, c: 2, x: 200, y: 120 }, sample_semantics: "intensity" },
};
const selection: ResearchSelection = { x: 18, y: 5, width: 64, height: 48, c: 1, z: 2, t: 1, level: 0 };
const workingBytes = 512 * 1024 ** 2;
const preview = {
  source_id: source.id, source_sha256: source.sha256, provenance: { selection },
  image: "data:image/png;base64,AA==", label_image: "data:image/png;base64,AQ==",
  preview: true, adopted: false, object_count: 2, seed_points: [[4, 7], [18, 30]],
};
const result = {
  id: "c".repeat(32), source_id: source.id, source_sha256: source.sha256, selection,
  kind: "segmentation", object_count: 2, revision_hash: "d".repeat(64), created_at: "2026-12-13",
};
const segmentation = {
  method: "transmitted_light", modality: "brightfield", polarity: "dark", diameter_px: 36,
  sensitivity: 0, exclude_border: false, add_seeds: [], remove_seeds: [],
};
const request = {
  source_id: source.id, selection, recipe: { working_bytes: workingBytes, steps: [], gates: [], measurement_channels: [1], segmentation },
};

type Props = ComponentProps<typeof TransmittedLightPanel>;
function setup(overrides: Partial<Props> = {}) {
  const execute = vi.fn().mockResolvedValue(preview);
  const onBusy = vi.fn(), onError = vi.fn(), onResult = vi.fn(), onSegmentationChannel = vi.fn(), onWorkingBytesChange = vi.fn();
  const props: Props = {
    api: { execute, createStudy: vi.fn(), openStudy: vi.fn(), getSnapshot: vi.fn(), addSources: vi.fn(),
      reviewResult: vi.fn(), exportResult: vi.fn(), cancelJob: vi.fn() },
    source, selection, workingBytes, onWorkingBytesChange, busy: false, onBusy, onError, onResult, onSegmentationChannel,
    ...overrides,
  };
  const view = render(<TransmittedLightPanel {...props} />);
  return { execute, onBusy, onError, onResult, onSegmentationChannel, onWorkingBytesChange,
    update: (next: Partial<Props>) => view.rerender(<TransmittedLightPanel {...props} {...next} />) };
}

const button = (name: string) => screen.getByRole("button", { name });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => screen.getByTestId("transmitted-light-save");
const inspect = () => screen.getByTestId("transmitted-light-preview");
const choose = () => { change("Modality", "brightfield"); change("Cell interior", "dark"); };
async function click(name: string) {
  await act(async () => { fireEvent.click(button(name)); });
}
async function open() {
  choose(); await click("Preview");
  const frame = screen.getByTestId("transmitted-light-image");
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 50, 320, 240));
  const point = (x: number, y: number) => fireEvent.click(frame, { clientX: 102 + x * 5, clientY: 52 + y * 5 });
  return { frame, point };
}

describe("Transmitted light inspector", () => {
  it("keeps memory settings compact until a field needs more space", () => {
    const { update } = setup();
    const control = () => screen.getByLabelText("Transmitted light memory allowance").closest("details")!;
    expect(control()).not.toBeNull();
    expect(control()).not.toHaveAttribute("open");
    expect(control().querySelector("summary")).toHaveTextContent("512 MiB");
    update({ workingBytes: 1024 });
    expect(control()).toHaveAttribute("open");
    expect(screen.getByText(/Increase the allowance/)).toBeVisible();
    expect(inspect()).toBeDisabled();
  });

  it("distinguishes editable watershed markers from counted objects", async () => {
    const { execute } = setup();
    execute.mockResolvedValueOnce({ ...preview, object_count: 1 });
    await open();
    await click("Remove seed");
    expect(screen.getByText("1 object")).toBeVisible();
    expect(screen.getByText("Some centers belong to filtered regions.")).toBeVisible();
  });

  it("requires explicit choices, reuses the source and allowance controls and previews the exact scalar crop", async () => {
    const { execute, onWorkingBytesChange, onSegmentationChannel, onResult } = setup({ channelNames: ["First", "Second"] });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(execute).not.toHaveBeenCalled();
    expect(screen.getByText("Raw source channel, T 2, Z 3")).toBeVisible();
    expect(screen.getByRole("option", { name: "2: Second" })).toHaveValue("1");
    change("Segmentation input", "0");
    expect(onSegmentationChannel).toHaveBeenCalledWith(0);
    change("Transmitted light memory allowance", String(1024 ** 3));
    expect(onWorkingBytesChange).toHaveBeenCalledWith(1024 ** 3);
    expect(inspect()).toBeDisabled();
    change("Modality", "brightfield");
    expect(save()).toBeDisabled();
    change("Cell interior", "dark");
    await click("Preview");
    expect(execute).toHaveBeenCalledExactlyOnceWith("preview_recipe", request);
    expect(onResult).not.toHaveBeenCalled();
    expect(button("Close preview")).toHaveFocus();
    fireEvent.keyDown(button("Close preview"), { key: "Tab", shiftKey: true });
    expect(button("Update preview")).toHaveFocus();
    fireEvent.keyDown(button("Update preview"), { key: "Escape" });
    expect(inspect()).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    await click("Inspect preview");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each(["RGB", "RGBA"])("discloses %s intensity and keeps Save busy through result adoption", async sample_semantics => {
    const { execute, onBusy, onResult } = setup({ source: { ...source, metadata: { ...source.metadata, sample_semantics } } });
    expect(screen.queryByLabelText("Segmentation input")).toBeNull();
    expect(screen.getByText(/RGB-derived intensity.*Z 3, T 2/)).toBeVisible();
    change("Modality", "phase_contrast"); change("Cell interior", "bright");
    change("Expected diameter (px)", "16.25"); change("Sensitivity", "-0.25");
    fireEvent.click(screen.getByLabelText("Exclude border cells"));
    let finish!: () => void;
    onResult.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    execute.mockResolvedValueOnce({ result });
    await click("Save result");
    expect(execute).toHaveBeenCalledExactlyOnceWith("run_recipe", { ...request, recipe: { ...request.recipe,
      measurement_channels: [], input_transform: "rgb_intensity", segmentation: { ...segmentation,
        modality: "phase_contrast", polarity: "bright", exclude_border: true, diameter_px: 16.25, sensitivity: -.25 } } });
    expect(onResult).toHaveBeenCalledWith(result);
    expect(onBusy).toHaveBeenCalledTimes(1);
    expect(inspect()).toBeDisabled(); expect(save()).toBeDisabled();
    await act(async () => finish());
    expect(onBusy).toHaveBeenLastCalledWith(null);
    expect(save()).toBeEnabled();
  });

  it("keeps invalid drafts visible and restores them on Escape without publishing", () => {
    const { execute } = setup(); choose();
    for (const [label, bad, restored] of [
      ["Expected diameter (px)", ["5.99", "257", "", "Infinity"], "36"],
      ["Sensitivity", ["1.01", "-1.1", "NaN", " "], "0"],
    ] as const) {
      for (const value of bad) {
        change(label, value);
        expect(screen.getByLabelText(label)).toHaveValue(value);
        expect(inspect()).toBeDisabled(); expect(save()).toBeDisabled();
      }
      fireEvent.keyDown(screen.getByLabelText(label), { key: "Escape" });
      expect(screen.getByLabelText(label)).toHaveValue(restored);
      expect(save()).toBeEnabled();
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("converts verified square pixels once and suppresses uncertain or conflicting scales", async () => {
    const calibration = { axes: "ZYX", spacing: [3, .25, .25], unit: "um" };
    const calibrated = { ...source, metadata: { ...source.metadata, physical_calibration: calibration } };
    const { update, execute } = setup({ source: calibrated });
    choose(); await click("Enter in µm");
    expect(screen.getByLabelText("Expected diameter (µm)")).toHaveValue("9");
    change("Expected diameter (µm)", "10.1");
    await click("Preview");
    expect(execute.mock.calls[0][1].recipe.segmentation.diameter_px).toBe(40.4);
    for (const other of [{ ...calibration, spacing: [3, .25, .3] }, { ...calibration, unit: "pixel" },
      { ...calibration, spacing: [3, 0, 0] }, { ...calibration, axes: "XYZ" }]) {
      update({ source: { ...source, metadata: { ...source.metadata, physical_calibration: other } } });
      expect(screen.queryByText("Enter in µm")).toBeNull();
      expect(screen.getByLabelText("Expected diameter (px)")).toHaveValue("36");
    }
    update({ source: { ...calibrated, metadata: { ...calibrated.metadata, levels: [
      { index: 0, dimensions: source.metadata.dimensions!, calibration: { ...calibration, spacing: [3, 1, 1] } }] } } });
    expect(screen.queryByText("Enter in µm")).toBeNull();
  });

  it("blocks volumes, overview levels, unavailable sources, invalid budgets and out-of-bounds selections", () => {
    const { execute, update } = setup();
    for (const next of [{ selection: { ...selection, z_stop: 3 } }, { selection: { ...selection, level: 1 } },
      { selection: { ...selection, width: 200 } }, { selection: { ...selection, c: -1 } }, { busy: true },
      { inputUnavailable: true }, { source: { ...source, locator_state: "relink-required" as const } }, { workingBytes: NaN }]) {
      update(next);
      choose();
      expect(save()).toBeDisabled(); expect(inspect()).toBeDisabled();
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([{ source_id: "other" }, { source_sha256: "other" }, { selection: { ...selection, t: 0 } }])(
    "does not adopt mismatched saved results %j", async mismatch => {
      const { execute, onResult, onError, onBusy } = setup(); choose();
      execute.mockResolvedValueOnce({ result: { ...result, ...mismatch } });
      await click("Save result");
      expect(onResult).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(expect.stringMatching(/does not match/));
      expect(onBusy).toHaveBeenLastCalledWith(null);
    });

  it.each(["Preview", "Save result"])("ignores a stale %s after changing planes and back", async action => {
    const { execute, update, onResult, onBusy, onError } = setup(); choose();
    let finish!: (value: unknown) => void;
    execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await click(action);
    expect(save()).toBeDisabled();
    update({ selection: { ...selection, z: 0 } }); update({ selection });
    await act(async () => finish(action === "Preview" ? preview : { result }));
    expect(onResult).not.toHaveBeenCalled(); expect(onError).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull(); expect(onBusy).toHaveBeenLastCalledWith(null);
  });
});

describe("Native inspection", () => {
  it("compares Otsu once on the same crop and shares zoom and scroll across three layers", async () => {
    const { execute } = setup();
    const { frame } = await open();
    const pane = screen.getByTestId("transmitted-light-viewport");
    await click("Native 1:1");
    expect(frame.style.width).toBe("64px");
    frame.setPointerCapture = vi.fn();
    fireEvent.pointerDown(frame, { pointerId: 2, button: 0, clientX: 40, clientY: 32 });
    fireEvent.pointerMove(frame, { pointerId: 2, clientX: 20, clientY: 19 });
    fireEvent.lostPointerCapture(frame, { pointerId: 2 });
    fireEvent.pointerMove(frame, { pointerId: 2, clientX: 0, clientY: 0 });
    expect(frame.setPointerCapture).toHaveBeenCalledWith(2);
    execute.mockResolvedValueOnce({ ...preview, label_image: "data:image/png;base64,Ag==", object_count: 4, seed_points: undefined });
    await click("Compare Otsu");
    expect(execute).toHaveBeenLastCalledWith("preview_recipe", { ...request, include_overlay: true,
      recipe: { ...request.recipe, segmentation: { method: "components", threshold: "otsu", polarity: "dark", exclude_border: false } } });
    expect(frame).toHaveAttribute("data-layer", "otsu");
    expect(screen.getByText(/Otsu 4, difference -2/)).toBeVisible();
    for (const layer of ["Raw", "Outlines", "Otsu"]) {
      await click(layer);
      expect(frame).toHaveAttribute("data-layer", layer.toLowerCase());
      expect(pane.scrollLeft).toBe(20); expect(pane.scrollTop).toBe(13);
      expect(button("Native 1:1")).toHaveAttribute("aria-pressed", "true");
    }
    expect(execute).toHaveBeenCalledTimes(2);
    await click("Fit");
    expect(button("Fit")).toHaveAttribute("aria-pressed", "true");
  });

  it("preserves corrections when the comparison fails and invalidates both layers after an allowance change", async () => {
    const { execute, onError, update } = setup();
    const { frame, point } = await open();
    await click("Add seed"); point(11, 12);
    const corrected = { ...preview, seed_points: [...preview.seed_points, [11, 12]] };
    execute.mockResolvedValueOnce(corrected);
    await click("Update preview");
    await click("Compare Otsu");
    fireEvent.error(frame.querySelector('img[data-layer="otsu"]:not([hidden])')!);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("Otsu"));
    expect(frame).toHaveAttribute("data-layer", "outlines");
    expect(screen.getByText("1 added, 0 removed")).toBeVisible();
    expect(save()).toBeEnabled();
    await click("Compare Otsu");
    update({ workingBytes: workingBytes * 2 });
    expect(frame).toHaveAttribute("data-layer", "raw");
    expect(save()).toBeDisabled();
    execute.mockResolvedValueOnce(corrected);
    await click("Update preview");
    expect(button("Compare Otsu")).toBeEnabled();
    expect(save()).toBeEnabled();
    const image = frame.querySelector("img:not([hidden])")!;
    Object.defineProperties(image, { naturalWidth: { value: 63 }, naturalHeight: { value: 48 } });
    fireEvent.load(image);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(save()).toBeDisabled();
    await click("Clear seed edits");
    expect(save()).toBeEnabled();
  });

  it("measures two crop pixels at fit zoom, resets edits and hides stale outlines until a rerun", async () => {
    const { execute } = setup();
    const { frame, point } = await open();
    await click("Add seed"); point(14, 20);
    await click("Measure diameter");
    point(-1, 20); point(10, 11); point(12, 13);
    expect(screen.getByRole("alert")).toHaveTextContent("6–256 px");
    point(27, 18);
    expect(button("Outlines")).toBeDisabled();
    expect(button("Add seed")).toBeDisabled();
    expect(frame).toHaveAttribute("data-layer", "raw");
    expect(frame.querySelectorAll("img")).toHaveLength(1);
    expect(within(screen.getByRole("dialog")).queryByText("2 objects")).toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
    await click("Update preview");
    expect(execute).toHaveBeenLastCalledWith("preview_recipe", { ...request, recipe: { ...request.recipe,
      segmentation: { ...segmentation, diameter_px: Math.hypot(17, 7) } } });
    expect(frame).toHaveAttribute("data-layer", "outlines");
    await click("Close preview");
    expect(screen.getByLabelText("Expected diameter (px)")).toHaveValue(String(Math.hypot(17, 7)));
  });

  it("offers keyboard marking in single and ten pixel increments", async () => {
    const { execute } = setup();
    const { frame } = await open();
    await click("Measure diameter");
    act(() => frame.focus());
    fireEvent.keyDown(frame, { key: "Enter" });
    fireEvent.keyDown(frame, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(frame, { key: "ArrowDown" });
    expect(screen.getByText("X 42, Y 25")).toBeVisible();
    fireEvent.keyDown(frame, { key: "Enter" });
    await click("Update preview");
    expect(execute.mock.lastCall![1].recipe.segmentation.diameter_px).toBe(Math.hypot(10, 1));
  });

  it("rejects duplicate, conflicting and non-center edits and saves only engine-verified relative [x,y] points", async () => {
    const { execute, onResult } = setup();
    const { point } = await open();
    point(12, 23);
    expect(save()).toBeEnabled();
    await click("Remove seed");
    point(42, 17);
    expect(screen.getByRole("alert")).toHaveTextContent(/automatic center/);
    point(4, 7); point(4, 7);
    expect(screen.getByRole("alert")).toHaveTextContent(/already/);
    await click("Add seed");
    point(4, 7); point(18, 30);
    expect(screen.getByRole("alert")).toHaveTextContent(/already/);
    point(12, 23); point(12, 23);
    expect(screen.getByText("1 added, 1 removed")).toBeVisible();
    expect(save()).toBeDisabled();
    await click("Close preview");
    expect(save()).toBeDisabled();
    await click("Inspect preview");
    execute.mockResolvedValueOnce({ ...preview, seed_points: [[18, 30], [12, 23]] });
    await click("Update preview");
    const corrected = { ...request, recipe: { ...request.recipe,
      segmentation: { ...segmentation, add_seeds: [[12, 23]], remove_seeds: [[4, 7]] } } };
    expect(execute).toHaveBeenLastCalledWith("preview_recipe", corrected);
    expect(save()).toBeEnabled();
    await click("Close preview");
    execute.mockResolvedValueOnce({ result });
    await click("Save result");
    expect(execute).toHaveBeenLastCalledWith("run_recipe", corrected);
    expect(onResult).toHaveBeenCalledWith(result);
  });

  it("recovers from a rejected foreground edit, supports undo and clear, and resets on setting changes", async () => {
    const { execute, onError } = setup();
    const { frame, point } = await open();
    await click("Add seed"); point(7, 8);
    execute.mockRejectedValueOnce(new Error("Choose a point inside detected foreground."));
    await click("Update preview");
    expect(onError).toHaveBeenCalledWith("Choose a point inside detected foreground.");
    expect(screen.getByRole("alert")).toHaveTextContent(/inside detected foreground/);
    expect(save()).toBeDisabled();
    await click("Undo");
    expect(frame).toHaveAttribute("data-layer", "outlines");
    expect(save()).toBeEnabled();
    await click("Remove seed"); point(4, 7);
    execute.mockResolvedValueOnce({ ...preview, object_count: 1, seed_points: [[18, 30]] });
    await click("Update preview");
    await click("Clear edits");
    expect(frame).toHaveAttribute("data-layer", "raw");
    await click("Remove seed"); point(4, 7);
    expect(screen.getByText("0 added, 1 removed")).toBeVisible();
    await click("Close preview");
    change("Sensitivity", "0.4");
    expect(inspect()).toHaveTextContent("Preview");
    await click("Preview");
    expect(execute.mock.lastCall![1].recipe.segmentation).toEqual({ ...segmentation, sensitivity: .4 });
  });

  it("caps pending seed additions at 128", async () => {
    const { execute } = setup();
    const { point } = await open();
    await click("Add seed");
    for (let i = 0; i < 129; i++) point(i % 64, Math.floor(i / 64));
    expect(screen.getByRole("alert")).toHaveTextContent(/128/);
    execute.mockRejectedValueOnce(new Error("Test worker rejection"));
    await click("Update preview");
    expect(execute.mock.lastCall![1].recipe.segmentation.add_seeds).toHaveLength(128);
  });

  it("invalidates an active dialog on fingerprint change without reviving it for the same ID", async () => {
    const { update } = setup();
    await open();
    await click("Measure diameter");
    update({ source: { ...source, sha256: "f".repeat(64) } });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Modality")).toHaveValue("");
    update({ source });
    expect(inspect()).toBeDisabled();
  });

  it("offers the exact verified recipe to Agent and clears it on settings or plane changes", async () => {
    const onVerifiedRecipe = vi.fn(), onOpenAgent = vi.fn();
    const { update } = setup({ onVerifiedRecipe, onOpenAgent });
    choose();
    expect(onVerifiedRecipe).toHaveBeenLastCalledWith(null);
    await click("Preview");
    await click("Close preview");
    await click("Set up Agent with this preview");
    expect(onOpenAgent).toHaveBeenCalledOnce();
    expect(onVerifiedRecipe).toHaveBeenLastCalledWith(request.recipe);
    change("Sensitivity", "0.4");
    expect(onVerifiedRecipe).toHaveBeenLastCalledWith(null);
    await click("Preview");
    expect(onVerifiedRecipe.mock.lastCall?.[0].segmentation.sensitivity).toBe(0.4);
    update({ selection: { ...selection, t: 0 } });
    expect(onVerifiedRecipe).toHaveBeenLastCalledWith(null);
  });

  it("rejects malformed previews before showing an outline or accepting corrections", async () => {
    const { execute, onError } = setup(); choose();
    for (const invalid of [{ adopted: true }, { image: "other" }, { label_image: "" }, { object_count: -1 },
      { source_id: undefined }, { source_sha256: undefined }, { provenance: undefined },
      { source_id: "stale" }, { source_sha256: "stale" },
      { seed_points: [[1.2, 3]] }, { seed_points: [[64, 0]] }, { seed_points: [[3, 1], [3, 1]] },
      { provenance: { selection: { ...selection, c: 0 } } }]) {
      execute.mockResolvedValueOnce({ ...preview, ...invalid });
      await click("Preview");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(onError).toHaveBeenCalledTimes(1);
      onError.mockClear();
    }
  });
});
