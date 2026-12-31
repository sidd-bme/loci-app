// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ImageWindowApi,
  ImageWindowInteraction,
  ImageWindowPresentation,
  ImageWindowState,
} from "../shared/image-window-api";
import type { ImageViewTargetSnapshot } from "../shared/image-view-contracts";
import type { ResearchDesktopApi, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import { DEFAULT_PREFERENCES } from "./preferences";
import { DetachedControlPanel } from "./DetachedControlPanel";
import type { SourceHistogram } from "./DisplayHistogram";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const source: ResearchSource = {
  id: "a".repeat(32),
  name: "Shared stack",
  sha256: "1".repeat(64),
  metadata: {
    format: "OME-TIFF",
    dimensions: { x: 128, y: 96, z: 3, t: 2, c: 1 },
    levels: [{ index: 0, dimensions: { x: 128, y: 96, z: 3, t: 2, c: 1 } }],
    channel_names: ["Signal"],
  },
};

const targets: ImageViewTargetSnapshot[] = ["a", "b"].map((suffix, index) => ({
  viewId: `view-${suffix}`,
  sessionEpoch: "epoch-a",
  generation: 1,
  sourceId: source.id,
  sourceSha256: source.sha256,
  resultId: null,
  resultRevisionHash: null,
}));

const snapshot: ResearchSnapshot = {
  project: { title: "Detached study" },
  sources: [source],
  results: [],
  samples: [],
  recipes: [],
  displays: [],
  selections: [],
  jobs: [],
  operations: {},
};

function defaults() {
  return [{ channel: 0, low: 0, high: 4095, gamma: 1, visible: true, color: "#ffffff" }];
}

function histogram(z = 1, t = 0, components = 1): SourceHistogram {
  return {
    source_id: source.id, source_sha256: source.sha256, sample_semantics: "none", display_revision: "sample",
    sample: { kind: "deterministic-nearest-whole-source", z, t, level: 0,
      shape: [5, 10], sample_count_per_component: 50, viewport_dependent: false },
    histograms: Array.from({ length: components }, (_, component) => ({
      component, label: `Signal ${component}`, units: "native scalar sample values", dtype: "uint16",
      sample_count: 50, min: 10 + component, max: 200 + component, bin_range: [10 + component, 200 + component],
      counts: [2, 45, 3], percentile_1: 20 + component, percentile_99: 190 + component,
    })),
  };
}

function setupApi(options: {
  initialPresentation?: ImageWindowPresentation;
  annotationConflict?: boolean;
  source?: ResearchSource;
  channels?: ImageWindowPresentation["channels"];
  savedState?: { interpretation?: string; camera?: unknown };
} = {}) {
  const activeSource = options.source ?? source;
  const activeTargets = targets.map((target) => ({
    ...target,
    sourceId: activeSource.id,
    sourceSha256: activeSource.sha256,
  }));
  const activeSnapshot: ResearchSnapshot = { ...snapshot, sources: [activeSource] };
  let stateListener: ((state: ImageWindowState) => void) | undefined;
  let interactionListener: ((event: { target: ImageViewTargetSnapshot; interaction: ImageWindowInteraction }) => void) | undefined;
  const state: ImageWindowState = {
    role: "control",
    views: activeTargets.map((target, index) => ({
      target,
      source: activeSource,
      label: `View ${index + 1}`,
      status: "ready",
      ...(index === 0 && options.initialPresentation ? { initialPresentation: options.initialPresentation } : {}),
    })),
    target: activeTargets[0],
    pinned: false,
  };
  const execute = vi.fn(async (_target: ImageViewTargetSnapshot, operation: string) => {
    if (operation === "viewer_defaults") {
      return { source_id: activeSource.id, source_sha256: activeSource.sha256,
        channels: options.channels ?? defaults() };
    }
    if (operation === "source_view") {
      return { source_id: activeSource.id, source_sha256: activeSource.sha256, revision: 4,
        state: options.savedState ?? null };
    }
    if (operation === "source_annotations") {
      return { source_id: activeSource.id, source_sha256: activeSource.sha256, revision: 2,
        annotations: [], can_undo: false, can_redo: false };
    }
    if (operation === "annotate_source" && options.annotationConflict) {
      throw new Error("Annotation revision conflict. Reload annotations before retrying.");
    }
    return {};
  });
  const api = {
    state: vi.fn(async () => state),
    onState: vi.fn((listener) => { stateListener = listener; return () => {}; }),
    onInteraction: vi.fn((listener) => { interactionListener = listener; return () => {}; }),
    onPresentation: vi.fn(() => () => {}),
    execute,
    publish: vi.fn(async () => {}),
    open: vi.fn(),
    arrange: vi.fn(),
    restore: vi.fn(),
    close: vi.fn(),
    closeAll: vi.fn(),
    reopen: vi.fn(),
    pin: vi.fn(),
    focus: vi.fn(),
    fullscreen: vi.fn(),
    presentation: vi.fn(),
    interact: vi.fn(),
    cancel: vi.fn(),
  } as unknown as ImageWindowApi;
  const researchApi = {
    getSnapshot: vi.fn(async () => activeSnapshot),
    saveAs: vi.fn(async () => activeSnapshot),
    execute: vi.fn(async () => histogram()),
  } as unknown as ResearchDesktopApi;
  return {
    api,
    researchApi,
    targets: activeTargets,
    changeLayout: (otherDisplayLayout?: ImageWindowState["otherDisplayLayout"]) => stateListener?.({ ...state, otherDisplayLayout }),
    emitState: (target: ImageViewTargetSnapshot, pinned = false) => stateListener?.({ ...state, target, pinned }),
    replaceTarget: (target: ImageViewTargetSnapshot, status: "ready" | "crashed") => stateListener?.({
      ...state, target, views: state.views.map(view => view.target.viewId === target.viewId ? { ...view, target, status } : view),
    }),
    emitInteraction: (target: ImageViewTargetSnapshot, interaction: ImageWindowInteraction) =>
      interactionListener?.({ target, interaction }),
  };
}

describe("DetachedControlPanel", () => {
  it("shares one plane sample across channels and applies exact levels only to the pinned viewer", async () => {
    const channels = [...defaults(), { ...defaults()[0], channel: 1, visible: false, gamma: 1.5, opacity: 0.4 }];
    const { api, researchApi, emitState } = setupApi({ channels, source: {
      ...source, metadata: { ...source.metadata, dimensions: { x: 128, y: 96, z: 3, t: 2, c: 2 },
        channel_names: ["Signal", "Signal"] },
    } });
    vi.mocked(researchApi.execute).mockResolvedValue(histogram(1, 0, 2));
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    await screen.findByRole("img", { name: "View 1 channel 1 histogram" });
    act(() => emitState(targets[0], true));
    expect(screen.getByText("Pinned target")).toBeVisible();
    fireEvent.change(screen.getByLabelText("View 1 histogram channel"), { target: { value: "1" } });
    const black = screen.getByRole("textbox", { name: "View 1 channel 2 black point value" });
    const publish = vi.mocked(api.publish);
    publish.mockClear();
    fireEvent.change(black, { target: { value: "4095" } });
    fireEvent.keyDown(black, { key: "Enter" });
    expect(black).toHaveAttribute("aria-invalid", "true");
    fireEvent.keyDown(black, { key: "Escape" });
    expect(black).toHaveValue("0");
    expect(publish).not.toHaveBeenCalled();
    fireEvent.change(black, { target: { value: "-23.5" } });
    fireEvent.keyDown(black, { key: "Enter" });
    await waitFor(() => expect(publish).toHaveBeenLastCalledWith(targets[0], expect.objectContaining({
      channels: [channels[0], { ...channels[1], low: -23.5 }],
    })));
    fireEvent.change(screen.getByRole("slider", { name: "View 1 channel 2 white point" }), { target: { value: "234" } });
    expect(screen.getByLabelText("View 1 channel 2 high")).toHaveValue("234");
    fireEvent.click(screen.getByRole("button", { name: "Trim 1–99%" }));
    expect(black).toHaveValue("21");
    fireEvent.click(screen.getByRole("button", { name: "Fit sample" }));
    await waitFor(() => expect(publish).toHaveBeenLastCalledWith(targets[0], expect.objectContaining({
      channels: [channels[0], { ...channels[1], low: 11, high: 201 }],
    })));
    expect(publish.mock.calls.every(([target]) => target.viewId === targets[0].viewId)).toBe(true);
    expect(researchApi.execute).toHaveBeenCalledExactlyOnceWith("viewer_histogram", { source_id: source.id, t: 0, z: 1, bins: 256 });
    act(() => emitState(targets[1]));
    await screen.findByRole("img", { name: "View 2 channel 1 histogram" });
    expect(screen.getByLabelText("View 2 channel 2 low")).toHaveValue("0");
    act(() => emitState(targets[0]));
    expect(screen.getByLabelText("View 1 histogram channel")).toHaveValue("1");
    expect(screen.getByLabelText("View 1 channel 2 black point value")).toHaveValue("11");
    expect(researchApi.execute).toHaveBeenCalledTimes(2);
  });

  it("discards out-of-order reads and refuses mismatched source, plane and component records", async () => {
    const { api, researchApi } = setupApi();
    let resolveFirst!: (result: unknown) => void;
    const read = vi.mocked(researchApi.execute)
      .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(histogram(2))
      .mockResolvedValueOnce({ ...histogram(2, 1), source_sha256: "9".repeat(64) })
      .mockResolvedValueOnce(histogram(2, 0))
      .mockResolvedValueOnce(histogram(2, 1, 2))
      .mockResolvedValueOnce(histogram(2, 1));
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("View 1 Z"), { target: { value: "3" } });
    const graph = await screen.findByRole("img", { name: "View 1 channel 1 histogram" });
    await act(async () => resolveFirst({ ...histogram(), histograms: [] }));
    expect(graph).toBeVisible();
    expect(screen.getByText("Source plane Z 3, T 1")).toBeVisible();
    fireEvent.change(screen.getByLabelText("View 1 time"), { target: { value: "2" } });
    expect(graph).not.toBeInTheDocument();
    for (let count = 3; count <= 5; count++) {
      const retry = await screen.findByRole("button", { name: "Retry histogram" });
      expect(read).toHaveBeenCalledTimes(count);
      expect(screen.queryByRole("button", { name: "Trim 1–99%" })).toBeNull();
      fireEvent.click(retry);
    }
    await screen.findByRole("img", { name: "View 1 channel 1 histogram" });
    expect(read).toHaveBeenLastCalledWith("viewer_histogram", { source_id: source.id, z: 2, t: 1, bins: 256 });
  });

  it("labels the source plane in projection and 3D modes without sampling either rendering", async () => {
    const { api, researchApi } = setupApi();
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    await screen.findByRole("img", { name: "View 1 channel 1 histogram" });
    fireEvent.change(screen.getByLabelText("View 1 projection"), { target: { value: "max" } });
    expect(screen.getByText(/Sampled before projection/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "3D" }));
    expect(screen.getByText(/Only this plane is sampled/)).toBeVisible();
    const panel = within(screen.getByRole("region", { name: "Histogram & levels for View 1" }));
    expect(panel.getByText("Source plane Z 2, T 1")).toBeVisible();
    expect(screen.getByText(/Native scalar values, 50 samples at level 0/)).toBeVisible();
    expect(researchApi.execute).toHaveBeenCalledTimes(1);
  });

  it("samples only the final active plane and stops queuing reads when hidden", async () => {
    const { api, researchApi, emitState } = setupApi();
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    await screen.findByRole("img", { name: "View 1 channel 1 histogram" });
    const read = vi.mocked(researchApi.execute).mockClear().mockResolvedValue(histogram(0, 1));
    vi.useFakeTimers();
    try {
      fireEvent.change(screen.getByLabelText("View 1 Z"), { target: { value: "3" } });
      act(() => emitState(targets[1]));
      fireEvent.change(screen.getByLabelText("View 2 time"), { target: { value: "2" } });
      fireEvent.change(screen.getByLabelText("View 2 Z"), { target: { value: "1" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(read).toHaveBeenCalledExactlyOnceWith("viewer_histogram", { source_id: source.id, z: 0, t: 1, bins: 256 });
      expect(screen.getByRole("img", { name: "View 2 channel 1 histogram" })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Histogram", pressed: true }));
      fireEvent.change(screen.getByLabelText("View 2 time"), { target: { value: "1" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(screen.queryByRole("img", { name: "View 2 channel 1 histogram" })).toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores late same-source samples after a crash and only hydrates the replacement when ready", async () => {
    const { api, researchApi, replaceTarget } = setupApi();
    let resolveFirst!: (result: unknown) => void;
    const read = vi.mocked(researchApi.execute).mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }));
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const replacement = { ...targets[0], generation: 2 };
    act(() => replaceTarget(replacement, "crashed"));
    expect(screen.getByText(/Reopen the image window to resume/)).toBeVisible();
    const reopen = screen.getByRole("button", { name: "Reopen View 1, Shared stack" });
    fireEvent.click(reopen);
    expect(api.reopen).toHaveBeenCalledWith(replacement);
    expect(api.focus).not.toHaveBeenCalled();
    expect(vi.mocked(api.execute).mock.calls.some(([target]) => target.generation === 2)).toBe(false);
    act(() => replaceTarget(replacement, "ready"));
    await screen.findByRole("img", { name: "View 1 channel 1 histogram" });
    await act(async () => resolveFirst({ ...histogram(), histograms: [] }));
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Fit sample" }));
    await waitFor(() => expect(api.publish).toHaveBeenLastCalledWith(replacement, expect.objectContaining({
      channels: [{ ...defaults()[0], low: 10, high: 200 }],
    })));
  });

  it("keeps invalid Z and time drafts out of the image and restores the last whole plane", async () => {
    const { api, researchApi } = setupApi();
    vi.mocked(researchApi.execute).mockResolvedValue(histogram());
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    await screen.findByRole("img", { name: "View 1 channel 1 histogram" });
    const before = vi.mocked(api.publish).mock.calls.length;
    for (const [name, value] of [["View 1 Z", 2], ["View 1 time", 1]] as const) {
      const input = screen.getByRole("spinbutton", { name });
      for (const invalid of ["", "1.5", "0", "100"]) {
        fireEvent.change(input, { target: { value: invalid } });
        expect(input).toHaveAttribute("aria-invalid", "true");
        expect(input).toHaveValue(invalid ? Number(invalid) : null);
        expect(within(screen.getByRole("region", { name: "Histogram & levels for View 1" }))
          .getByText("Source plane Z 2, T 1")).toBeVisible();
        fireEvent.keyDown(input, { key: "Escape" });
        expect(input).toHaveValue(value);
        expect(input).toHaveAttribute("aria-invalid", "false");
      }
    }
    expect(api.publish).toHaveBeenCalledTimes(before);
    expect(researchApi.execute).toHaveBeenCalledTimes(1);
  });

  it("keeps a palette stack's selected logical C bound to its one tone record across edits and channel changes", async () => {
    const palette: ResearchSource = { ...source, metadata: {
      ...source.metadata, dimensions: { ...source.metadata.dimensions!, c: 2 },
      sample_semantics: "RGB", channel_dtypes: ["uint16", "uint16"], channel_names: ["Red map", "Green map"],
    } };
    const initialPresentation: ImageWindowPresentation = {
      mode: "plane", projection: "plane", tool: "navigate", draft: [], annotations: [], camera: null,
      showScaleBar: true, showNavigator: true,
      selection: { x: 0, y: 0, width: 128, height: 96, t: 0, c: 1, z: 1, level: 0 },
      channels: [{ ...defaults()[0], channel: 1, high: 65535 }],
    };
    const { api, researchApi } = setupApi({ source: palette, initialPresentation });
    vi.mocked(researchApi.execute).mockImplementation(async (_op, args) => {
      const response = histogram(1, 0, 3);
      response.sample_semantics = "RGB";
      response.sample.c = (args as { c: number }).c;
      return response;
    });
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    await screen.findByRole("img", { name: "View 1 RGB tone histogram" });
    const choice = screen.getByLabelText("View 1 image channel");
    expect(choice).toHaveValue("1");
    expect(screen.queryByLabelText("View 1 projection")).toBeNull();
    expect(screen.getByText("Source plane Z 2, T 1, C 2")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Fit sample" }));
    const gamma = screen.getByRole("textbox", { name: "RGB gamma" });
    fireEvent.change(gamma, { target: { value: "1.3" } });
    fireEvent.keyDown(gamma, { key: "Enter" });
    const expected = { ...defaults()[0], gamma: 1.3, low: 10, high: 202 };
    await waitFor(() => expect(api.publish).toHaveBeenLastCalledWith(targets[0], expect.objectContaining({
      channels: [{ ...expected, channel: 1 }], selection: initialPresentation.selection,
    })));
    fireEvent.change(choice, { target: { value: "0" } });
    await screen.findByRole("img", { name: "View 1 RGB tone histogram" });
    expect(researchApi.execute).toHaveBeenLastCalledWith("viewer_histogram", expect.objectContaining({ c: 0, z: 1 }));
    expect(api.publish).toHaveBeenLastCalledWith(targets[0], expect.objectContaining({
      channels: [expected], selection: { ...initialPresentation.selection, c: 0 },
    }));
  });

  it("binds RGB reads to logical C and excludes alpha from the shared tone curve", async () => {
    const rgba: ResearchSource = { ...source, metadata: {
      ...source.metadata, sample_semantics: "RGBA", channel_dtypes: ["uint8"],
    } };
    const { api, researchApi } = setupApi({ source: rgba, channels: [{ ...defaults()[0], high: 255 }] });
    const response = histogram(1, 0, 4);
    response.sample_semantics = "RGBA";
    response.sample.c = 0;
    response.histograms[3] = { ...response.histograms[3], min: 0, max: 255, bin_range: [0, 255] };
    response.histograms.reverse();
    vi.mocked(researchApi.execute)
      .mockResolvedValueOnce({ ...response, sample: { ...response.sample, c: 1 } })
      .mockResolvedValueOnce(response);
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry histogram" }));
    const graph = await screen.findByRole("img", { name: "View 1 RGB tone histogram" });
    expect(graph.querySelectorAll("path")).toHaveLength(3);
    expect(researchApi.execute).toHaveBeenLastCalledWith("viewer_histogram", { source_id: source.id, t: 0, z: 1, c: 0, bins: 256 });
    fireEvent.click(screen.getByRole("button", { name: "Fit sample" }));
    await waitFor(() => expect(api.publish).toHaveBeenLastCalledWith(targets[0], expect.objectContaining({
      channels: [{ ...defaults()[0], low: 10, high: 202 }],
    })));
    const white = screen.getByLabelText("View 1 RGB tone white point value");
    fireEvent.change(white, { target: { value: "256" } });
    fireEvent.keyDown(white, { key: "Enter" });
    expect(white).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("View 1 RGB tone white point")).toHaveValue("202");
  });

  it("offers tiling only when the native host can fit both current viewers", async () => {
    const { api, researchApi, targets, changeLayout } = setupApi();
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={() => {}} />);
    await waitFor(() => expect(api.publish).toHaveBeenCalled());
    expect(screen.queryByText("Tile on other display")).toBeNull();
    act(() => changeLayout("columns"));
    fireEvent.click(screen.getByRole("button", { name: "Tile on other display" }));
    await waitFor(() => expect(api.arrange).toHaveBeenCalledExactlyOnceWith(targets));
    act(() => changeLayout());
    expect(screen.queryByText("Tile on other display")).toBeNull();
    expect(api.closeAll).not.toHaveBeenCalled();
  });
  it("retains the final drawing event when camera updates arrive in the same React batch", async () => {
    const { api, researchApi, emitInteraction } = setupApi();
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={() => {}} />);
    await waitFor(() => expect(api.publish).toHaveBeenCalled());
    const points = [{ x: 10, y: 10 }, { x: 30, y: 30 }];
    act(() => {
      emitInteraction(targets[0], { kind: "draft", plane: { t: 0, z: 1 }, points });
      emitInteraction(targets[0], { kind: "camera", camera: { x: 60, y: 40, scale: 2 } });
    });
    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([target, value]) =>
      target.viewId === targets[0].viewId && JSON.stringify(value.draft) === JSON.stringify(points) && value.camera?.scale === 2)).toBe(true));
  });

  it("keeps the newer focused target when the startup snapshot arrives late", async () => {
    const { api, researchApi, emitState } = setupApi();
    const stale = await api.state();
    let resolveState!: (value: ImageWindowState) => void;
    vi.mocked(api.state).mockImplementation(() => new Promise((resolve) => { resolveState = resolve; }));
    render(<DetachedControlPanel api={api} researchApi={researchApi} preferences={DEFAULT_PREFERENCES} onReturn={() => {}} />);
    act(() => emitState(targets[1]));
    await act(async () => resolveState(stale));
    await waitFor(() => expect(screen.getByRole("region", { name: "Controls for View 2" })).toBeVisible());
    expect(screen.queryByRole("region", { name: "Controls for View 1" })).not.toBeInTheDocument();
  });

  it("keeps same-source controller drafts independent and publishes through the matching target", async () => {
    const { api, researchApi, emitInteraction } = setupApi();
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    await waitFor(() => {
      const publishedTargets = vi.mocked(api.publish).mock.calls.map(([target]) => target.viewId);
      expect(publishedTargets).toContain("view-a");
      expect(publishedTargets).toContain("view-b");
    });
    act(() => emitInteraction(targets[1], { kind: "draft", plane: { t: 0, z: 1 }, points: [{ x: 21, y: 22 }] }));

    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([publishedTarget, value]) =>
      publishedTarget.viewId === "view-b" && value.draft[0]?.x === 21)).toBe(true));
    expect(vi.mocked(api.publish).mock.calls.some(([publishedTarget, value]) =>
      publishedTarget.viewId === "view-a" && value.draft[0]?.x === 21)).toBe(false);
    expect(vi.mocked(api.execute).mock.calls.some(([, operation]) => operation === "save_source_view")).toBe(false);

    const annotationLoads = vi.mocked(api.execute).mock.calls.filter(([, operation]) => operation === "source_annotations");
    expect(annotationLoads.map(([boundTarget]) => boundTarget.viewId).sort()).toEqual(["view-a", "view-b"]);
    const hydrationCalls = vi.mocked(api.execute).mock.calls.filter(([, operation]) =>
      operation === "viewer_defaults" || operation === "source_view");
    expect(hydrationCalls.every((call) => call.length === 3)).toBe(true);
  });

  it("adopts restored local display state only after source verification and resets drafts and annotations", async () => {
    const initialPresentation: ImageWindowPresentation = {
      mode: "volume",
      selection: { x: 0, y: 0, width: 128, height: 96, t: 1, c: 0, z: 2, level: 0 },
      channels: [{ channel: 0, low: 12, high: 1200, gamma: 1.4, visible: true, color: "#00ff00" }],
      projection: "plane",
      tool: "polygon",
      draft: [{ x: 30, y: 31 }],
      annotations: [{ id: "restored", kind: "point", points: [{ x: 4, y: 5 }],
        label: "stale", color: "#ffffff", z: 0, t: 0 }],
      camera: { x: 64, y: 48, scale: 2 },
      showScaleBar: false,
      showNavigator: false,
    };
    const { api, researchApi } = setupApi({ initialPresentation });
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([publishedTarget, value]) =>
      publishedTarget.viewId === "view-a" && value.mode === "volume" && value.selection.t === 1 &&
      value.channels[0].low === 12 && value.camera?.scale === 2)).toBe(true));
    const restoredPublish = vi.mocked(api.publish).mock.calls.find(([publishedTarget, value]) =>
      publishedTarget.viewId === "view-a" && value.mode === "volume")?.[1];
    expect(restoredPublish?.tool).toBe("navigate");
    expect(restoredPublish?.draft).toEqual([]);
    expect(restoredPublish?.annotations).toEqual([]);
    expect(vi.mocked(api.execute).mock.calls.some(([boundTarget, operation]) =>
      boundTarget.viewId === "view-a" && operation === "viewer_defaults")).toBe(true);
    expect(vi.mocked(api.execute).mock.calls.some(([boundTarget, operation]) =>
      boundTarget.viewId === "view-a" && operation === "source_view")).toBe(true);
  });

  it("keeps an explicit plane and null camera over older saved volume settings", async () => {
    const initialPresentation: ImageWindowPresentation = {
      mode: "plane",
      selection: { x: 0, y: 0, width: 128, height: 96, t: 0, c: 0, z: 1, level: 0 },
      channels: defaults(),
      projection: "plane",
      tool: "navigate",
      draft: [],
      annotations: [],
      camera: null,
      showScaleBar: true,
      showNavigator: true,
    };
    const { api, researchApi } = setupApi({ initialPresentation, savedState: {
      interpretation: "volume", camera: { x: 20, y: 30, scale: 2 },
    } });
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([target, value]) =>
      target.viewId === "view-a" && value.mode === "plane" && value.camera === null)).toBe(true));
    expect(screen.getByRole("button", { name: "2D", pressed: true })).toBeInTheDocument();
  });

  it("targets native window actions without changing study state", async () => {
    const { api, researchApi } = setupApi();
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    const viewCard = await within(screen.getByLabelText("Detached image windows")).findByText("View 2");
    const article = viewCard.closest("article")!;
    // The source itself brings its window forward. With both windows open
    // there is no disabled third picker or duplicate Show action.
    expect(screen.queryByLabelText("Open source in a new view")).toBeNull();
    expect(within(article).getAllByRole("button")).toHaveLength(3);
    expect(within(article).queryByRole("button", { name: "Show" })).toBeNull();
    fireEvent.click(within(article).getByRole("button", { name: "Show View 2, Shared stack" }));
    fireEvent.click(Array.from(article.querySelectorAll("button")).find((button) => button.textContent?.includes("Full screen"))!);

    expect(api.focus).toHaveBeenCalledWith(targets[1]);
    expect(api.fullscreen).toHaveBeenCalledWith(targets[1], true);
    expect(researchApi.getSnapshot).toHaveBeenCalledTimes(1);
  });

  it("shows annotation conflicts and preserves the unsaved draft across explicit reload", async () => {
    const { api, researchApi, emitInteraction } = setupApi({ annotationConflict: true });
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    await screen.findByRole("button", { name: "Point" });
    fireEvent.click(screen.getByRole("button", { name: "Point" }));
    act(() => emitInteraction(targets[0], { kind: "draft", plane: { t: 0, z: 1 }, points: [{ x: 18, y: 19 }] }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save annotation" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Save annotation" }));

    const reload = await screen.findByRole("button", { name: "Reload annotations" });
    expect(screen.getByRole("alert")).toHaveTextContent("revision conflict");
    fireEvent.click(reload);
    await screen.findByText(/unsaved draft was preserved/i);
    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([publishedTarget, value]) =>
      publishedTarget.viewId === "view-a" && value.draft[0]?.x === 18)).toBe(true));
  });

  it("treats declared RGB samples as one tone channel without scalar or 3D controls", async () => {
    const rgbSource: ResearchSource = {
      ...source,
      id: "b".repeat(32),
      sha256: "2".repeat(64),
      name: "Colour slide",
      metadata: {
        ...source.metadata,
        dimensions: { x: 128, y: 96, z: 1, t: 1, c: 3 },
        levels: [{ index: 0, dimensions: { x: 128, y: 96, z: 1, t: 1, c: 3 } }],
        sample_semantics: "RGB",
        channel_names: undefined,
      },
    };
    const tone = [{ channel: 0, low: 0, high: 255, gamma: 1, visible: true, color: "#ffffff" }];
    const { api, researchApi } = setupApi({ source: rgbSource, channels: tone });
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    const controls = await screen.findByRole("region", { name: "Controls for View 1" });
    expect(await within(controls).findByLabelText("RGB black point")).toBeInTheDocument();
    expect(within(controls).getByLabelText("RGB white point")).toBeInTheDocument();
    expect(within(controls).getByLabelText("RGB gamma")).toBeInTheDocument();
    expect(within(controls).queryByLabelText("View 1 channel 1 visible")).not.toBeInTheDocument();
    expect(within(controls).queryByRole("button", { name: "3D" })).not.toBeInTheDocument();
    expect(within(controls).queryByLabelText("View 1 Z")).not.toBeInTheDocument();
    expect(within(controls).queryByLabelText("View 1 projection")).not.toBeInTheDocument();
    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([, presentation]) =>
      presentation.channels.length === 1 && presentation.channels[0].channel === 0)).toBe(true));
  });

  it("identifies the recorded calibration order independently of the source array axes", async () => {
    const { api, researchApi } = setupApi({ source: { ...source, metadata: {
      ...source.metadata, axes: "TCZYX", physical_calibration: { axes: "ZYX", spacing: [5, 3, 2], unit: "µm" },
    } } });
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    const controls = await screen.findByRole("region", { name: "Controls for View 1" });
    const spacing = await within(controls).findByText("Spacing (ZYX)");
    expect(spacing.nextElementSibling).toHaveTextContent("5 × 3 × 2 µm");
    expect(within(controls).getByText("TCZYX")).toBeInTheDocument();
  });

  it("edits medical window and level through exact low/high conversions", async () => {
    const medicalSource: ResearchSource = {
      ...source,
      id: "c".repeat(32),
      sha256: "3".repeat(64),
      source_kind: "medical",
      metadata: {
        shape: [4, 96, 128],
        geometry: { axes: "ZYX", unit: "mm", frame: "LPS", affine: [[0.7, 0, 0, 10], [0, 0.8, 0, 20], [0, 0, 2.5, 30], [0, 0, 0, 1]] },
      },
    };
    const { api, researchApi } = setupApi({
      source: medicalSource,
      channels: [{ channel: 0, low: 0, high: 400, gamma: 1, visible: true, color: "#ffffff" }],
    });
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    const controls = await screen.findByRole("region", { name: "Controls for View 1" });
    const windowInput = await within(controls).findByLabelText("View 1 channel 1 window");
    expect(within(controls).getByText("Spacing (XYZ)")).toBeInTheDocument();
    const levelInput = within(controls).getByLabelText("View 1 channel 1 level");
    // Wait for the source-bound initial presentation and input effects before
    // exercising a user edit; mounting the label alone is not hydration.
    await waitFor(() => {
      expect(windowInput).toHaveValue("400");
      expect(levelInput).toHaveValue("200");
      expect(vi.mocked(api.publish).mock.calls.some(([target, presentation]) =>
        target.viewId === "view-a" && target.sourceId === medicalSource.id &&
        presentation.channels[0].low === 0 && presentation.channels[0].high === 400)).toBe(true);
    });
    fireEvent.focus(windowInput);
    fireEvent.change(windowInput, { target: { value: "200" } });
    expect(windowInput).toHaveValue("200");
    fireEvent.blur(windowInput);
    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([, presentation]) =>
      presentation.channels[0].low === 100 && presentation.channels[0].high === 300)).toBe(true));

    fireEvent.focus(levelInput);
    fireEvent.change(levelInput, { target: { value: "50" } });
    expect(levelInput).toHaveValue("50");
    fireEvent.blur(levelInput);
    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([, presentation]) =>
      presentation.channels[0].low === -50 && presentation.channels[0].high === 150)).toBe(true));
    expect(within(controls).getByText("LPS")).toBeInTheDocument();
    expect(within(controls).getByText("0.7 × 0.8 × 2.5 mm")).toBeInTheDocument();
  });

  it("keeps scalar channel colour, visibility, range, gamma, and opacity controls", async () => {
    const scalarSource: ResearchSource = {
      ...source,
      id: "d".repeat(32),
      sha256: "4".repeat(64),
      metadata: {
        ...source.metadata,
        dimensions: { x: 128, y: 96, z: 1, t: 1, c: 2 },
        levels: [{ index: 0, dimensions: { x: 128, y: 96, z: 1, t: 1, c: 2 } }],
        channel_names: ["Signal A", "Signal B"],
        sample_semantics: "scalar",
      },
    };
    const scalarChannels = [
      { channel: 0, low: 0, high: 100, gamma: 1, visible: true, color: "#ff0000", opacity: 1 },
      { channel: 1, low: 5, high: 500, gamma: 1.2, visible: true, color: "#00ff00", opacity: 0.8 },
    ];
    const { api, researchApi } = setupApi({ source: scalarSource, channels: scalarChannels });
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    expect(await screen.findByLabelText("View 1 channel 2 visible")).toBeChecked();
    expect(screen.getByLabelText("View 1 channel 2 color")).toBeInTheDocument();
    expect(screen.getByLabelText("View 1 channel 2 low")).toBeInTheDocument();
    expect(screen.getByLabelText("View 1 channel 2 high")).toBeInTheDocument();
    expect(screen.getByLabelText("View 1 channel 2 gamma")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("View 1 channel 2 opacity"), { target: { value: "0.35" } });
    expect(screen.getByLabelText("View 1 channel 2 opacity value")).toHaveTextContent("0.35");
    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([, presentation]) =>
      presentation.channels[1].opacity === 0.35)).toBe(true));
  });

  it("publishes an explicit per-view interpretation", async () => {
    const { api, researchApi } = setupApi();
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);

    fireEvent.change(await screen.findByLabelText("View 1 Open as"), { target: { value: "fluorescence" } });
    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([target, presentation]) =>
      target.viewId === "view-a" && presentation.interpretation === "fluorescence")).toBe(true));
    expect(screen.getByText(/not marker or fluorophore declarations/i)).toBeInTheDocument();
  });

  it("merges a volume-display channel subset without losing a simultaneous draft", async () => {
    const scalarSource: ResearchSource = {
      ...source,
      id: "e".repeat(32),
      sha256: "5".repeat(64),
      metadata: {
        ...source.metadata,
        dimensions: { x: 128, y: 96, z: 3, t: 1, c: 2 },
        levels: [{ index: 0, dimensions: { x: 128, y: 96, z: 3, t: 1, c: 2 } }],
        channel_names: ["A", "B"],
      },
    };
    const scalarChannels = [
      { channel: 0, low: 0, high: 100, gamma: 1, visible: true, color: "#ff0000", opacity: 1 },
      { channel: 1, low: 10, high: 500, gamma: 1, visible: true, color: "#00ff00", opacity: 0.7 },
    ];
    const { api, researchApi, targets: activeTargets, emitInteraction } = setupApi({
      source: scalarSource,
      channels: scalarChannels,
    });
    render(<DetachedControlPanel api={api} researchApi={researchApi}
      preferences={DEFAULT_PREFERENCES} onReturn={vi.fn()} />);
    await waitFor(() => expect(api.publish).toHaveBeenCalled());

    act(() => {
      emitInteraction(activeTargets[0], {
        kind: "draft",
        plane: { t: 0, z: 1 },
        points: [{ x: 31, y: 32 }],
      });
      emitInteraction(activeTargets[0], {
        kind: "volume-display",
        channels: [{ channel: 0, low: 20, high: 80, gamma: 1.4, visible: true, color: "#0000ff", opacity: 0.5 }],
        renderMode: "mip",
        quality: 80,
      });
    });

    await waitFor(() => expect(vi.mocked(api.publish).mock.calls.some(([target, presentation]) =>
      target.viewId === "view-a" && presentation.draft[0]?.x === 31 &&
      presentation.volumeDisplay?.renderMode === "mip" && presentation.volumeDisplay.quality === 80 &&
      presentation.channels[0].low === 20 && presentation.channels[0].opacity === 0.5 &&
      presentation.channels[1].low === 10 && presentation.channels[1].opacity === 0.7)).toBe(true));
  });
});
