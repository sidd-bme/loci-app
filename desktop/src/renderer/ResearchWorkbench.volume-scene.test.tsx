// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import { isVolumeOpeningPreviewRequestId, type VolumeOpeningPreviewEvent, type VolumeOpeningPreviewPayload } from "../shared/volume-opening-preview";
import type { VolumeOpeningDesktopApi } from "./useVolumeOpeningPreview";
import type { ResearchAgentSessionsSnapshot, ResearchDesktopApi, ResearchResult, ResearchSnapshot, ResearchSource, ResearchWorkspaceChange } from "../shared/research-contracts";
import type { RawVolumeOpeningRenderStatus, RawVolumeRefinementRequest, RawVolumeResponse } from "./RawVolumeViewport";
import type { VolumeDisplayControls } from "./raw-volume-display";
import type { SavedSourceView } from "./source-view-store";
import type { VolumeSceneAdapter, VolumeSceneSnapshot, VolumeViewDocument, VolumeViewState } from "./volume-scene-types";
import ResearchWorkbench from "./ResearchWorkbench";
import agentSessions from "./__fixtures__/agent-sessions-snapshot.json";

const renderers = vi.hoisted(() => new Map<string, {
  snapshot: VolumeSceneSnapshot; locked: boolean; changed: (() => void) | null; appliedStates: VolumeViewState[];
}>());

const openingRenderer = vi.hoisted(() => ({
  current: null as { volume: RawVolumeResponse | null; notify: (status: RawVolumeOpeningRenderStatus) => void } | null,
}));

const volumeRequests = vi.hoisted(() => ({
  current: null as { volume: RawVolumeResponse | null; request: (request: RawVolumeRefinementRequest) => void; loading: boolean } | null,
}));

// Keep the Workbench, SourceViewStore and VolumeSceneBridge real. The test boundary
// replaces GPU rendering with an explicit adapter, never the lifecycle under test.
vi.mock("./RawVolumeViewport", async () => {
  const React = await import("react");
  return { RawVolumeViewport: ({ volume, loading, error, sceneHandleRef, onSceneChange, labelResult, labelPayload, onOpeningVolumeRender, externalDisplay, onDisplayChange, onRequestRefinement }: {
    externalDisplay: VolumeDisplayControls; onDisplayChange: (display: VolumeDisplayControls) => void;
    volume: RawVolumeResponse | null; loading: boolean;
    onRequestRefinement: (request: RawVolumeRefinementRequest) => void;
    onOpeningVolumeRender?: (status: RawVolumeOpeningRenderStatus) => void;
    error?: string | null;
    sceneHandleRef?: RefObject<VolumeSceneAdapter | null>; onSceneChange?: () => void;
    labelResult?: { result_id: string; revision_hash: string } | null;
    labelPayload?: { result: { result_id: string; revision_hash: string; label_sha256: string } } | null;
  }) => {
    const sourceId = !loading ? volume?.context.source_id : undefined;
    const entry = sourceId ? renderers.get(sourceId) : undefined;
    // The imperative test handle must describe the same commit as the ready DOM marker.
    React.useLayoutEffect(() => {
      volumeRequests.current = { volume, request: onRequestRefinement, loading };
      return () => { volumeRequests.current = null; };
    }, [loading, onRequestRefinement, volume]);
    React.useEffect(() => {
      if (!onOpeningVolumeRender) return;
      openingRenderer.current = { volume, notify: onOpeningVolumeRender };
      return () => { openingRenderer.current = null; };
    }, [onOpeningVolumeRender, volume]);
    React.useEffect(() => {
      if (!entry || !sceneHandleRef) return;
      entry.snapshot.state.t = volume!.context.t;
      entry.snapshot.state.channels = volume!.context.components.map(component => component.channel_index);
      if (labelResult && labelPayload?.result.result_id === labelResult.result_id && labelPayload.result.revision_hash === labelResult.revision_hash)
        entry.snapshot.state.result = structuredClone(labelPayload.result);
      const adapter: VolumeSceneAdapter = {
        snapshot: () => structuredClone(entry.snapshot),
        apply: async (state) => {
          entry.appliedStates.push(structuredClone(state)); entry.snapshot.state = structuredClone(state);
          // Actual scene application resolves after a rendered frame, allowing
          // Workbench target effects to commit while the renderer is locked.
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        },
        capture: async () => { throw new Error("Lifecycle regression must not request an image capture."); },
        lock: (locked) => { entry.locked = locked; },
      };
      sceneHandleRef.current = adapter; entry.changed = onSceneChange ?? null;
      onSceneChange?.();
      return () => { if (sceneHandleRef.current === adapter) sceneHandleRef.current = null; entry.changed = null; };
    }, [entry, volume, sceneHandleRef, onSceneChange, labelResult?.result_id, labelResult?.revision_hash, labelPayload]);
    return error ? <p role="status">{error}</p> : entry ? <div aria-label="Mock volume renderer ready" data-render-mode={externalDisplay?.renderMode}>
      <button type="button" onClick={() => onDisplayChange({ ...externalDisplay,
        channels: externalDisplay.channels.map(channel => channel.channel === 1 ? { ...channel, visible: false } : channel),
      })}>Hide mock Reference</button>
      <button type="button" onClick={() => {
        if (entry.locked) throw new Error("A human edit reached the locked mock renderer.");
        entry.snapshot.liveEpoch++;
        entry.snapshot.state.crosshair_source_xyz = [11, 3, 1];
        onSceneChange?.();
      }}>Move mock crosshair</button>
    </div> : <div aria-label="Mock volume renderer loading" />;
  } };
});

vi.mock("./VolumeOpeningPreview", () => ({
  VolumeOpeningPreview: ({ payload, onHide, preparingVerifiedVolume }: {
    payload: VolumeOpeningPreviewPayload; onHide: (id: string) => void; preparingVerifiedVolume?: boolean;
  }) => <section aria-label="Opening 3D preview">
    <h2>{preparingVerifiedVolume ? "Source verified" : "Verifying source"}</h2>
    <button type="button" onClick={() => onHide(payload.opening_id)}>Hide preview</button>
  </section>,
}));

function provisionalEvents(api: VolumeOpeningDesktopApi, reply: () => ReturnType<NonNullable<ResearchDesktopApi["openVolumeImage"]>>) {
  let listener: ((event: VolumeOpeningPreviewEvent) => void) | undefined;
  const unsubscribe = vi.fn(() => { listener = undefined; });
  api.onVolumeOpeningPreview = (callback) => { listener = callback; return unsubscribe; };
  const open = vi.fn((_previewRequestId?: string) => reply());
  api.openVolumeImage = open;
  return { open, unsubscribe, emit: (requestId: string, openingId = requestId, inventory = "2".repeat(64)) =>
    act(() => listener?.({ request_id: requestId, preview: {
      schema_version: "loci.volume-opening-preview/v1",
      opening_id: openingId,
      source_inventory_sha256: inventory,
      context: {} as VolumeOpeningPreviewPayload["context"],
    } })),
    clear: (requestId: string) => act(() => listener?.({ request_id: requestId, preview: null })),
  };
}

const first: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), name: "First volume", source_kind: "native",
  metadata: { format: "OME-TIFF", axes: "TCZYX", sample_semantics: "none", channel_names: ["Signal", "Reference"], channel_dtypes: ["uint8", "uint8"],
    dimensions: { x: 64, y: 48, z: 3, t: 2, c: 2 }, levels: [{ index: 0, dimensions: { x: 64, y: 48, z: 3, t: 2, c: 2 } }] },
};
const second: ResearchSource = { ...structuredClone(first), id: "c".repeat(32), sha256: "d".repeat(64), name: "Second volume" };
const child: ResearchResult = {
  id: "7".repeat(32), revision_hash: "8".repeat(64), source_id: first.id, source_sha256: first.sha256,
  kind: "corrected-labels", method_label: "External correction", created_at: "2026-11-09T09:00:00Z", object_count: 2,
  arrays: { labels: { shape: [3, 48, 64], dtype: "uint32" } },
};
const childBinding = { result_id: child.id, revision_hash: child.revision_hash, label_sha256: "9".repeat(64) };
const scene = (): VolumeViewState => ({
  t: 0, channels: [0], result: null, selected_object: null,
  representation: { mode: "volume", extent: "context", render_mode: "blend", quality: 50 },
  camera: { projection: "parallel", position_xyz: [0, 0, 40], focal_point_xyz: [0, 0, 0], view_up_xyz: [0, 1, 0],
    clipping_range: [.1, 100], view_angle_degrees: 30, parallel_scale: 10, frame: "image", unit: "pixel" },
  crosshair_source_xyz: [2, 3, 1], clipping: { enabled: false, axis: "z", position_percent: 50 },
  refinement: { target_long_axis: 128, focus_region_xyzxyz: null },
  layout: { mode: "four", expanded_pane: null, pane_order: ["axial", "coronal", "sagittal", "volume"], col_split: 50, row_split: 50 },
  labels: { visible: false, opacity: .4, selected_only: false },
});
function gate() {
  let entered = false;
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { release, entered: () => entered, wait: async () => { entered = true; await promise; } };
}

beforeEach(() => {
  renderers.clear();
  for (const source of [first, second]) renderers.set(source.id, {
    snapshot: { state: scene(), liveEpoch: 0, rendererGeneration: 1, busy: false, available: true }, locked: false, changed: null, appliedStates: [],
  });
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const context = Object.fromEntries(["setTransform", "fillRect", "drawImage", "beginPath", "moveTo", "lineTo", "closePath", "arc",
    "stroke", "fillText", "setLineDash", "save", "restore", "ellipse", "fill"].map((name) => [name, vi.fn()]));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const width = this.matches(".image-viewport > canvas") ? 640 : 0;
    const height = width ? 480 : 0;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect;
  });
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null; onerror: (() => void) | null = null;
    naturalWidth = 64; naturalHeight = 48; private value = "";
    set src(value: string) { this.value = value; queueMicrotask(() => this.onload?.()); }
    get src() { return this.value; }
  });
});
afterEach(async () => {
  cleanup();
  await act(async () => { await Promise.resolve(); });
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

function fixture() {
  let study: ResearchSnapshot = {
    project: { project_id: "e".repeat(32), title: "Volume lifecycle fixture" }, sources: [first, second],
    results: [], samples: [], recipes: [], displays: [], selections: [], jobs: [],
    operations: { view: { mutates: false, summary: "View" }, volume_view: { mutates: false, summary: "Volume state" } },
    workspace: { revision: 0, closed_sources: [], hidden_results: [] },
  };
  const events: string[] = [];
  let lastPresence: Record<string, unknown> | null = null;
  const sourceViews = new Map<string, SavedSourceView>([first, second].map((source) => [source.id,
    { source_id: source.id, source_sha256: source.sha256, revision: 0, state: null }]));
  const volumeViews = new Map<string, VolumeViewDocument>([first, second].map((source) => [source.id,
    { schema: "loci.volume-view/v1", source_id: source.id, source_sha256: source.sha256, geometry_sha256: "f".repeat(64), revision: 0, display_revision: 0, state: null }]));
  let nextSave: ReturnType<typeof gate> | null = null;
  let nextRead: ReturnType<typeof gate> | null = null;
  let nextRawVolume: ReturnType<typeof gate> | null = null;
  let nextSnapshot: ReturnType<typeof gate> | null = null;
  let agentRequest: Record<string, unknown> | null = null;
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>): Promise<unknown> => {
    if (operation === "result") return { result: structuredClone(child), measurements: [{ label: 17 }, { label: 65536 }] };
    if (operation === "volume_labels") return { result: structuredClone(childBinding) };
    const sourceId = String(request.source_id);
    const source = [first, second].find((item) => item.id === sourceId);
    if (operation === "volume_view_requests") return { requests: agentRequest?.status === "queued" ? [structuredClone(agentRequest)] : [] };
    if (operation === "volume_view_request_apply") {
      if (!agentRequest || request.request_id !== agentRequest.request_id) throw new Error("Fixture request identity mismatch");
      const previous = volumeViews.get(first.id)!;
      const token = agentRequest.expected_live as Record<string, unknown>;
      if (request.live_token && JSON.stringify(request.live_token) !== JSON.stringify(token)) throw new Error("Fixture request token mismatch");
      const saved: VolumeViewDocument = { ...previous, revision: previous.revision + 1,
        state: structuredClone(agentRequest.proposed_state) as VolumeViewState };
      volumeViews.set(first.id, saved); agentRequest.status = "applying";
      return { request_id: agentRequest.request_id, status: "applying", live_token: { ...token, revision: saved.revision }, view: structuredClone(saved) };
    }
    if (operation === "volume_view_request_complete" || operation === "volume_view_request_fail") {
      if (!agentRequest || request.request_id !== agentRequest.request_id) throw new Error("Fixture request identity mismatch");
      agentRequest.status = operation === "volume_view_request_complete" ? "complete" : "failed";
      if (operation === "volume_view_request_fail") agentRequest.reason = request.reason;
      return { request_id: agentRequest.request_id, status: agentRequest.status };
    }
    if (!source) return {};
    if (operation === "viewer_defaults") {
      events.push(`source-defaults:${sourceId}`);
      return { source_id: sourceId, source_sha256: source.sha256, basis: "Synthetic acquisition range",
        channels: [{ channel: 0, low: 0, high: 255, gamma: 1, color: "#ffffff", opacity: 1, visible: true },
          { channel: 1, low: 0, high: 255, gamma: 1, color: "#00ff00", opacity: 1, visible: false }] };
    }
    if (operation === "source_view") return structuredClone(sourceViews.get(sourceId));
    if (operation === "save_source_view") {
      const previous = sourceViews.get(sourceId)!;
      if (request.expected_revision !== previous.revision) throw new Error("Fixture source display conflict");
      const saved = { ...previous, revision: previous.revision + 1, state: structuredClone(request.state) as SavedSourceView["state"] };
      sourceViews.set(sourceId, saved); return structuredClone(saved);
    }
    if (operation === "source_annotations") return { source_id: sourceId, source_sha256: source.sha256, revision: 0, annotations: [], can_undo: false, can_redo: false };
    if (operation === "viewer_tile") return { image: "data:image/png;base64,fixture", source_sha256: source.sha256,
      ...(request.overview ? { source_extent: [64, 48], width: 64, height: 48,
        selection: { t: request.t ?? 0, z: request.z ?? 0, c: request.c ?? 0, z_stop: request.z_stop ?? null }, projection: request.projection ?? null } : { selection: request.selection }) };
    if (operation === "viewer_volume") {
      if (nextRawVolume) { const pending = nextRawVolume; nextRawVolume = null; await pending.wait(); }
      return { schema_version: 1, context: { source_id: sourceId, source_sha256: source.sha256, t: request.t,
        components: (request.channel_indices as number[]).map(channel_index => ({ channel_index })) },
        focus: request.focus_region_xyzxyz ? { source_extent_xyzxyz: request.focus_region_xyzxyz } : null };
    }
    if (operation === "volume_view") {
      if (nextRead) { const pending = nextRead; nextRead = null; await pending.wait(); }
      return { ...structuredClone(volumeViews.get(sourceId)), display_revision: sourceViews.get(sourceId)!.revision };
    }
    if (operation === "save_volume_view") {
      if (nextSave) { const pending = nextSave; nextSave = null; await pending.wait(); }
      const previous = volumeViews.get(sourceId)!;
      if (request.expected_revision !== previous.revision || request.expected_display_revision !== sourceViews.get(sourceId)!.revision)
        throw new Error("Fixture volume scene conflict");
      const saved: VolumeViewDocument = { ...previous, revision: previous.revision + 1, display_revision: Number(request.expected_display_revision), state: structuredClone(request.state) as VolumeViewState };
      volumeViews.set(sourceId, saved); events.push(`scene-saved:${sourceId}:${saved.revision}`);
      return structuredClone(saved);
    }
    if (operation === "volume_view_presence") {
      if (request.available && (request.revision !== volumeViews.get(sourceId)!.revision || request.display_revision !== sourceViews.get(sourceId)!.revision))
        throw new Error("Fixture presence does not match persisted scene");
      if (sourceId === first.id) lastPresence = structuredClone(request);
      return structuredClone(request);
    }
    return {};
  });
  const openImages = vi.fn(async () => { events.push("native-open-images"); return null; });
  const openStudy = vi.fn(async (): Promise<ResearchSnapshot | null> => { events.push("native-open-study"); return null; });
  const updateWorkspace = vi.fn(async (change: ResearchWorkspaceChange) => {
    events.push("native-close-source");
    const hidden = new Set(change.sources.filter((item) => !item.visible).map((item) => item.id));
    study = { ...study, sources: study.sources.filter((item) => !hidden.has(item.id)),
      workspace: { revision: change.expected_revision + 1, closed_sources: [first, second].filter((item) => hidden.has(item.id)), hidden_results: [] } };
    return study;
  });
  const api = { getSnapshot: vi.fn(async () => {
    const captured = study;
    if (nextSnapshot) { const pending = nextSnapshot; nextSnapshot = null; await pending.wait(); }
    return captured;
  }), execute, openImages, openStudy, updateWorkspace,
    createStudy: vi.fn(async () => study), addSources: vi.fn(async () => study), reviewResult: vi.fn(), exportResult: vi.fn(), cancelJob: vi.fn() } as ResearchDesktopApi;
  return { api, execute, events, openImages, openStudy, updateWorkspace,
    isSceneReady: () => lastPresence?.available === true && Number(lastPresence.revision) > 0,
    state: () => structuredClone(volumeViews.get(first.id)!),
    holdSave: () => { const pending = gate(); nextSave = pending; return pending; },
    holdRead: () => { const pending = gate(); nextRead = pending; return pending; },
    holdRawVolume: () => { const pending = gate(); nextRawVolume = pending; return pending; },
    holdSnapshot: () => { const pending = gate(); nextSnapshot = pending; return pending; },
    publishExternalChild: (change: (snapshot: ResearchSnapshot) => void = () => undefined) => {
      study = { ...structuredClone(study), results: [structuredClone(child)] }; change(study);
    },
    externalSceneEdit: () => {
      const previous = volumeViews.get(first.id)!;
      const state = structuredClone(previous.state!); state.labels.opacity = .2;
      volumeViews.set(first.id, { ...previous, revision: previous.revision + 1, state });
    },
    externalDisplayEdit: () => {
      const previous = sourceViews.get(first.id)!;
      sourceViews.set(first.id, { ...previous, revision: previous.revision + 1 });
    },
    requestStatus: () => agentRequest?.status,
    queueAgentSet: (state: VolumeViewState) => {
      if (!lastPresence?.available) throw new Error("Fixture must publish a ready scene before queuing an agent edit");
      const expected_live = Object.fromEntries(["view_id", "renderer_generation", "live_epoch", "revision", "display_revision"].map(key => [key, lastPresence![key]]));
      agentRequest = { request_id: "6".repeat(32), source_id: first.id, source_sha256: first.sha256,
        kind: "set", status: "queued", expected_live, proposed_state: structuredClone(state), panes: [], max_size: 1024 };
      renderers.get(first.id)!.changed?.();
    },
  };
}

async function openVolume(f: ReturnType<typeof fixture>, initialized = true) {
  const mounted = render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
  const open = await screen.findByRole("button", { name: "3D volume" });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  await screen.findByLabelText("Mock volume renderer ready");
  if (initialized) await waitFor(() => expect(f.isSceneReady()).toBe(true));
  return mounted;
}
function beginPointer() {
  const event = new Event("pointerdown", { bubbles: true }); Object.defineProperty(event, "pointerId", { value: 17 });
  fireEvent(screen.getByLabelText("Mock volume renderer ready"), event);
}
function endPointer() {
  const event = new Event("pointerup", { bubbles: true }); Object.defineProperty(event, "pointerId", { value: 17 }); fireEvent(window, event);
}

function pointerClick(element: Element) {
  for (const type of ["pointerdown", "pointerup"]) {
    const event = new Event(type, { bubbles: true }); Object.defineProperty(event, "pointerId", { value: 23 });
    fireEvent(element, event);
  }
  fireEvent.click(element);
}

function openVolumeFromFileMenu() {
  fireEvent.click(screen.getByText("File", { selector: "summary" }));
  fireEvent.click(screen.getByRole("button", { name: "Open image in 3D…" }));
}

describe("Volume refinement ordering", () => {
  it.each(["before", "after"])("keeps the requested focus when the in-flight overview completes %s it", async (order) => {
    const f = fixture();
    await openVolume(f, false);
    const initialVolume = volumeRequests.current!.volume;
    expect(initialVolume?.context).toMatchObject({ source_id: first.id, source_sha256: first.sha256, t: 0 });
    expect(initialVolume?.focus).toBeNull();
    expect(volumeRequests.current!.loading).toBe(false);
    const overview = f.holdRawVolume();
    act(() => { volumeRequests.current!.request({ target_long_axis: 256 }); });
    expect(overview.entered()).toBe(true);
    expect(volumeRequests.current!.loading).toBe(true);

    const focus = f.holdRawVolume();
    const extent: NonNullable<RawVolumeRefinementRequest["focus_region_xyzxyz"]> = [4, 35, 3, 34, 0, 2];
    act(() => { volumeRequests.current!.request({ target_long_axis: 256, focus_region_xyzxyz: extent }); });
    expect(focus.entered()).toBe(true);
    expect(f.execute).toHaveBeenCalledWith("viewer_volume", {
      source_id: first.id, t: 0, channel_indices: [0], target_long_axis: 256, focus_region_xyzxyz: extent,
    });

    if (order === "before") {
      await act(async () => { overview.release(); });
      expect(volumeRequests.current!.volume).toBe(initialVolume);
      expect(volumeRequests.current!.loading).toBe(true);
    }
    await act(async () => { focus.release(); });
    const focused = volumeRequests.current!.volume;
    expect(focused?.focus?.source_extent_xyzxyz).toEqual(extent);
    expect(volumeRequests.current!.loading).toBe(false);

    if (order === "after") {
      await act(async () => { overview.release(); });
      expect(volumeRequests.current!.volume).toBe(focused);
      expect(volumeRequests.current!.loading).toBe(false);
    }
  });
});

describe("Direct image open in 3D", () => {
  it.each(["native", "ome_zarr"] as const)("opens the exact imported %s source from welcome without 2D tiling", async (kind) => {
    const f = fixture();
    const snapshot = structuredClone((await f.api.getSnapshot())!);
    snapshot.sources[1].source_kind = kind;
    const defaults = gate();
    const execute = f.execute.getMockImplementation()!;
    f.api.getSnapshot = vi.fn().mockResolvedValue(null);
    f.api.openVolumeImage = vi.fn().mockResolvedValue({
      snapshot, imported_sources: [{ id: second.id, sha256: second.sha256 }],
    });
    f.execute.mockImplementation(async (operation, request) => {
      if (operation === "viewer_defaults" && request.source_id === second.id) await defaults.wait();
      return execute(operation, request);
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open image in 3D…" }));
    await screen.findByRole("heading", { name: "Preparing image…" });
    expect(defaults.entered()).toBe(true);
    expect(f.execute.mock.calls.some(([operation]) => operation === "viewer_volume")).toBe(false);
    await act(async () => { defaults.release(); });
    await screen.findByLabelText("Mock volume renderer ready");
    expect(f.execute).toHaveBeenCalledWith("viewer_volume", expect.objectContaining({ source_id: second.id }));
    expect(f.execute.mock.calls.some(([operation, request]) => operation === "viewer_tile" && request.source_id === second.id)).toBe(false);
    expect(screen.getByLabelText("Active image")).toHaveTextContent(second.name);
    fireEvent.click(screen.getByRole("button", { name: "2D image" }));
    await screen.findByLabelText(`Image viewer: ${second.name}`);
  });

  it("reopens the current source through File and prepares its display again", async () => {
    const f = fixture();
    const snapshot = (await f.api.getSnapshot())!;
    f.api.openVolumeImage = vi.fn().mockResolvedValue({
      snapshot, imported_sources: [{ id: first.id, sha256: first.sha256 }],
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    openVolumeFromFileMenu();
    await screen.findByLabelText("Mock volume renderer ready");
    expect(f.events.filter(event => event === `source-defaults:${first.id}`)).toHaveLength(2);
    expect(f.execute).toHaveBeenCalledWith("viewer_volume", expect.objectContaining({ source_id: first.id }));
  });

  it.each([
    { kind: "ome_zarr", known: false, saved: false, expected: "mip" },
    { kind: "ome_zarr", known: true, saved: false, expected: "blend" },
    { kind: "ome_zarr", known: false, saved: true, expected: "blend" },
    { kind: "native", known: false, saved: false, expected: "mip" },
    { kind: "native", known: true, saved: false, expected: "blend" },
    { kind: "native", known: false, saved: true, expected: "blend" },
    { kind: "medical", known: false, saved: false, expected: "mip" },
    { kind: "medical", known: true, saved: false, expected: "blend" },
    { kind: "medical", known: false, saved: true, expected: "blend" },
  ] as const)("seeds $expected on direct open of $kind (known $known, saved $saved)", async ({ kind, known, saved, expected }) => {
    const f = fixture();
    const snapshot = structuredClone((await f.api.getSnapshot())!);
    snapshot.sources[1].source_kind = kind;
    if (kind === "medical") {
      snapshot.sources[1].metadata = {
        format: "NIfTI", axes: "ZYX", shape: [3, 48, 64],
        geometry: { frame: "RAS", unit: "mm", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1.5, 0], [0, 0, 0, 1]] },
      };
    }
    if (saved) {
      await f.execute("save_source_view", {
        source_id: second.id, expected_revision: 0, state: {
          interpretation: "auto", projection: "plane", camera: null, rgb_mapping: null,
          selection: { x: 0, y: 0, width: 64, height: 48, t: 0, c: 0, z: 1, level: 0 },
          channels: [{ channel: 0, low: 10, high: 70, gamma: 1, color: "#ffffff", opacity: 1, visible: true }],
        },
      });
    }
    f.api.getSnapshot = vi.fn().mockResolvedValue({ ...snapshot, sources: known ? snapshot.sources : [snapshot.sources[0]] });
    f.api.openVolumeImage = vi.fn().mockResolvedValue({
      snapshot, imported_sources: [{ id: second.id, sha256: second.sha256 }],
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    openVolumeFromFileMenu();
    expect(await screen.findByLabelText("Mock volume renderer ready")).toHaveAttribute("data-render-mode", expected);
  });

  it.each([
    ["nifti", "mip"],
    ["nrrd", "blend"],
    ["dicom-series", "blend"],
  ])("opens a first 3D view for %s in %s and returns to the original image", async (format, expected) => {
    const f = fixture();
    const snapshot = structuredClone((await f.api.getSnapshot())!);
    snapshot.sources[0].source_kind = "medical";
    snapshot.sources[0].metadata = {
      format, axes: "ZYX", shape: [3, 48, 64],
      geometry: { frame: "LPS", unit: "mm", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1.5, 0], [0, 0, 0, 1]] },
    };
    f.api.getSnapshot = vi.fn().mockResolvedValue(snapshot);
    await openVolume(f);
    expect(screen.getByLabelText("Mock volume renderer ready")).toHaveAttribute("data-render-mode", expected);
    fireEvent.click(screen.getByRole("button", { name: "2D image" }));
    expect(await screen.findByLabelText(`Image viewer: ${first.name}`)).toBeVisible();
  });

  it("keeps the normal 2D to 3D mode for an OME-Zarr source", async () => {
    const f = fixture();
    const snapshot = structuredClone((await f.api.getSnapshot())!);
    snapshot.sources[0].source_kind = "ome_zarr";
    f.api.getSnapshot = vi.fn().mockResolvedValue(snapshot);
    await openVolume(f);
    expect(screen.getByLabelText("Mock volume renderer ready")).toHaveAttribute("data-render-mode", "blend");
  });

  it.each(["source change", "study reopen"])("ignores delayed 3D preparation after a %s", async (boundary) => {
    const f = fixture();
    const snapshot = (await f.api.getSnapshot())!;
    const defaults = gate();
    const execute = f.execute.getMockImplementation()!;
    f.api.openVolumeImage = vi.fn().mockResolvedValue({
      snapshot, imported_sources: [{ id: second.id, sha256: second.sha256 }],
    });
    f.openStudy.mockResolvedValueOnce(snapshot);
    f.execute.mockImplementation(async (operation, request) => {
      if (!defaults.entered() && operation === "viewer_defaults" && request.source_id === second.id) await defaults.wait();
      return execute(operation, request);
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    openVolumeFromFileMenu();
    await waitFor(() => expect(defaults.entered()).toBe(true));

    if (boundary === "source change") {
      fireEvent.click(screen.getByRole("button", { name: first.name }));
      await screen.findByLabelText(`Image viewer: ${first.name}`);
      fireEvent.click(screen.getByRole("button", { name: second.name }));
    } else {
      fireEvent.click(screen.getByText("File", { selector: "summary" }));
      fireEvent.click(screen.getByRole("button", { name: "Open study" }));
    }
    await screen.findByLabelText(`Image viewer: ${second.name}`);
    await act(async () => { defaults.release(); });
    expect(f.execute.mock.calls.some(([operation]) => operation === "viewer_volume")).toBe(false);
    expect(screen.getByRole("button", { name: "3D volume" })).toBeEnabled();
  });

  it("opens a single plane in 2D and explains the volume requirement", async () => {
    const f = fixture();
    const snapshot = structuredClone((await f.api.getSnapshot())!);
    const plane = snapshot.sources[1];
    plane.metadata.dimensions!.z = 1;
    plane.metadata.levels![0].dimensions.z = 1;
    f.api.openVolumeImage = vi.fn().mockResolvedValue({
      snapshot, imported_sources: [{ id: plane.id, sha256: plane.sha256 }],
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    openVolumeFromFileMenu();
    await screen.findByLabelText(`Image viewer: ${plane.name}`);
    expect(screen.getByRole("alert")).toHaveTextContent("Opened in 2D. Raw 3D rendering requires at least two source Z planes.");
    expect(f.execute.mock.calls.some(([operation]) => operation === "viewer_volume")).toBe(false);
  });

  it("ignores an import binding that disagrees with the source fingerprint", async () => {
    const f = fixture();
    const snapshot = (await f.api.getSnapshot())!;
    f.api.openVolumeImage = vi.fn().mockResolvedValue({
      snapshot, imported_sources: [{ id: second.id, sha256: first.sha256 }],
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    openVolumeFromFileMenu();
    expect(await screen.findByRole("alert")).toHaveTextContent("The import did not identify one image for 3D.");
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    expect(f.execute.mock.calls.some(([operation]) => operation === "viewer_volume")).toBe(false);
  });

  it("keeps picker cancellation quiet and reports import failure on welcome", async () => {
    const f = fixture();
    const open = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("Could not decode the selected TIFF."));
    f.api.getSnapshot = vi.fn().mockResolvedValue(null);
    f.api.openVolumeImage = open;
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Open image in 3D…" });
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith());
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not decode the selected TIFF.");
    expect(screen.getByRole("button", { name: "Open images" })).toBeEnabled();
  });

  it("lets a researcher hide an authorized provisional canvas without affecting the verified Welcome open", async () => {
    const f = fixture();
    const snapshot = structuredClone((await f.api.getSnapshot())!);
    snapshot.sources[1].source_kind = "ome_zarr";
    Object.assign(snapshot.sources[1].metadata, { ome_zarr: { session_inventory_sha256: "2".repeat(64) } });
    const pending = gate();
    f.api.getSnapshot = vi.fn().mockResolvedValue(null);
    const preview = provisionalEvents(f.api, async () => {
      await pending.wait();
      return { snapshot, imported_sources: [{ id: second.id, sha256: second.sha256 }] };
    });
    const mounted = render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    const unrelated = "00000000-0000-4000-8000-000000000000";
    preview.emit(unrelated);
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open image in 3D…" }));
    await waitFor(() => expect(preview.open).toHaveBeenCalledOnce());
    const requestId = preview.open.mock.calls[0][0]!;
    expect(isVolumeOpeningPreviewRequestId(requestId)).toBe(true);
    preview.emit(unrelated);
    preview.emit(requestId, unrelated);
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
    preview.emit(requestId);
    expect(screen.getByRole("region", { name: "Opening 3D preview" })).toHaveTextContent("Verifying source");
    expect(mounted.container.querySelector("main")).toHaveAttribute("inert");
    expect(f.execute.mock.calls.some(([operation]) => operation === "viewer_volume")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Hide preview" }));
    preview.emit(requestId);
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();

    await act(async () => pending.release());
    await screen.findByLabelText("Mock volume renderer ready");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Active image")).toHaveTextContent(second.name);
    expect(f.execute).toHaveBeenCalledWith("viewer_volume", expect.objectContaining({ source_id: second.id }));
    mounted.unmount();
    expect(preview.unsubscribe).toHaveBeenCalledOnce();
  });

  it("clears a cancelled File preview and ignores its events during a later direct open", async () => {
    const f = fixture();
    const firstRequest = gate();
    const secondRequest = gate();
    const snapshot = structuredClone((await f.api.getSnapshot())!);
    snapshot.sources[1].source_kind = "ome_zarr";
    Object.assign(snapshot.sources[1].metadata, { ome_zarr: { session_inventory_sha256: "4".repeat(64) } });
    const preview = provisionalEvents(f.api, async () => {
      if (!firstRequest.entered()) { await firstRequest.wait(); return null; }
      await secondRequest.wait();
      return { snapshot, imported_sources: [{ id: second.id, sha256: second.sha256 }] };
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    openVolumeFromFileMenu();
    await waitFor(() => expect(firstRequest.entered()).toBe(true));
    const oldRequest = preview.open.mock.calls[0][0]!;
    preview.emit(oldRequest);
    expect(screen.getByRole("region", { name: "Opening 3D preview" })).toBeVisible();
    preview.clear(oldRequest);
    preview.emit(oldRequest);
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
    await act(async () => firstRequest.release());
    await waitFor(() => expect(screen.getByRole("main")).not.toHaveAttribute("inert"));
    expect(screen.getByLabelText("Active image")).toHaveTextContent(first.name);
    expect(f.execute.mock.calls.some(([op]) => op === "viewer_volume")).toBe(false);

    openVolumeFromFileMenu();
    await waitFor(() => expect(secondRequest.entered()).toBe(true));
    const requestId = preview.open.mock.calls[1][0]!;
    expect(requestId).not.toBe(oldRequest);
    preview.emit(oldRequest);
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
    preview.emit(requestId);
    preview.clear(oldRequest);
    expect(screen.getByRole("region", { name: "Opening 3D preview" })).toBeVisible();
    await act(async () => secondRequest.release());
    expect(await screen.findByRole("alert")).toHaveTextContent("The source changed during verification.");
    await screen.findByLabelText("Mock volume renderer ready");
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
  });

  async function openMatchedPreview(
    f: ReturnType<typeof fixture>,
    { welcome = false, singlePlane = false }: { welcome?: boolean; singlePlane?: boolean } = {},
  ) {
    const snapshot = structuredClone((await f.api.getSnapshot())!);
    const source = snapshot.sources[1];
    source.source_kind = "ome_zarr";
    Object.assign(source.metadata, { ome_zarr: { session_inventory_sha256: "2".repeat(64) } });
    if (singlePlane) {
      source.metadata.dimensions!.z = 1;
      source.metadata.levels![0].dimensions.z = 1;
    }
    if (welcome) f.api.getSnapshot = vi.fn().mockResolvedValue(null);
    const pending = gate();
    const preview = provisionalEvents(f.api, async () => {
      await pending.wait();
      return { snapshot, imported_sources: [{ id: source.id, sha256: source.sha256 }] };
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    if (welcome) fireEvent.click(screen.getByRole("button", { name: "Open image in 3D…" }));
    else {
      await screen.findByLabelText(`Image viewer: ${first.name}`);
      openVolumeFromFileMenu();
    }
    await waitFor(() => expect(pending.entered()).toBe(true));
    const openingId = preview.open.mock.calls[0][0]!;
    preview.emit(openingId);
    const panel = screen.getByRole("region", { name: "Opening 3D preview" });
    expect(panel).toHaveTextContent("Verifying source");
    await act(async () => pending.release());
    return { panel, preview, openingId };
  }

  it("keeps the same Welcome preview through verification until the exact context paints", async () => {
    const f = fixture();
    const blockedVolume = f.holdRawVolume();
    const { panel, preview, openingId } = await openMatchedPreview(f, { welcome: true });
    await waitFor(() => expect(blockedVolume.entered()).toBe(true));
    expect(screen.getByRole("region", { name: "Opening 3D preview" })).toBe(panel);
    expect(panel).toHaveTextContent("Source verified");
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
    preview.clear(openingId);
    preview.emit(openingId);
    expect(screen.getByRole("region", { name: "Opening 3D preview" })).toBe(panel);

    await act(async () => blockedVolume.release());
    await screen.findByLabelText("Mock volume renderer ready");
    await waitFor(() => expect(openingRenderer.current?.volume).toBeTruthy());
    const draw = openingRenderer.current!;
    act(() => draw.notify({ kind: "painted", volume: structuredClone(draw.volume!) }));
    expect(screen.getByRole("region", { name: "Opening 3D preview" })).toBe(panel);
    act(() => draw.notify({ kind: "painted", volume: draw.volume! }));
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
    expect(screen.getByLabelText("Active image")).toHaveTextContent(second.name);
  });

  it("removes a verified preview when the selected document navigates before the draw", async () => {
    const f = fixture();
    const blockedVolume = f.holdRawVolume();
    await openMatchedPreview(f);
    await waitFor(() => expect(blockedVolume.entered()).toBe(true));
    expect(screen.getByRole("region", { name: "Opening 3D preview" })).toHaveTextContent("Source verified");
    fireEvent.click(screen.getByRole("button", { name: first.name }));
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
    await act(async () => blockedVolume.release());
    expect(screen.getByLabelText("Active image")).toHaveTextContent(first.name);
  });

  it("keeps the 2D fallback error visible after a matching preview", async () => {
    const f = fixture();
    await openMatchedPreview(f, { singlePlane: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("Opened in 2D.");
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
  });

  it("removes the matching preview as soon as verified graphics fail", async () => {
    const f = fixture();
    await openMatchedPreview(f);
    await screen.findByLabelText("Mock volume renderer ready");
    await waitFor(() => expect(openingRenderer.current?.volume).toBeTruthy());
    expect(screen.getByRole("region", { name: "Opening 3D preview" })).toHaveTextContent("Source verified");
    const draw = openingRenderer.current!;
    act(() => draw.notify({ kind: "failed" }));
    expect(screen.queryByRole("region", { name: "Opening 3D preview" })).toBeNull();
  });

  it("reports a volume load failure and lets the researcher return to the selected 2D image", async () => {
    const f = fixture();
    const snapshot = (await f.api.getSnapshot())!;
    const execute = f.execute.getMockImplementation()!;
    f.api.openVolumeImage = vi.fn().mockResolvedValue({
      snapshot, imported_sources: [{ id: second.id, sha256: second.sha256 }],
    });
    f.execute.mockImplementation(async (operation, request) => {
      if (operation === "viewer_volume") throw new Error("Could not read the volume data.");
      return execute(operation, request);
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    openVolumeFromFileMenu();
    expect(await screen.findByText("Could not read the volume data.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "2D image" }));
    await screen.findByLabelText(`Image viewer: ${second.name}`);
  });
});

async function holdOlderAutosave(f: ReturnType<typeof fixture>) {
  const renderer = renderers.get(first.id)!, pending = f.holdSave();
  await act(async () => {
    renderer.snapshot.liveEpoch++;
    renderer.snapshot.state.labels.selected_only = true;
    renderer.changed?.();
  });
  await waitFor(() => expect(pending.entered()).toBe(true));
  return { renderer, pending };
}

describe("Workbench volume scene lifecycle barriers", () => {
  it("does not describe an empty initial 3D view as a saved revision", async () => {
    const f = fixture();
    const pending = f.holdSave();
    await openVolume(f, false);
    try {
      await waitFor(() => expect(pending.entered()).toBe(true));
      expect(screen.queryByText(/Shared 3D view saved/)).not.toBeInTheDocument();
    } finally { await act(async () => pending.release()); }
    expect(await screen.findByText("Shared 3D view saved, revision 1")).toBeVisible();
  });

  it.each(["pointer", "keyboard"])("saves the exact view before leaving 3D by %s", async input => {
    const f = fixture(); await openVolume(f);
    const pending = f.holdSave();
    fireEvent.click(screen.getByRole("button", { name: "Move mock crosshair" }));
    const current = structuredClone(renderers.get(first.id)!.snapshot.state);
    const back = screen.getByRole("button", { name: "2D image" });
    expect(screen.queryByRole("button", { name: "Return to 2D" })).not.toBeInTheDocument();
    if (input === "pointer") pointerClick(back);
    else {
      back.focus();
      fireEvent.keyDown(back, { key: "Enter" });
      fireEvent.click(back, { detail: 0 });
    }
    try {
      await waitFor(() => expect(pending.entered()).toBe(true));
      expect(screen.getByText("Saving 3D view…")).toBeVisible();
      expect(back).toBeDisabled();
      expect(screen.getByLabelText("Mock volume renderer ready")).toBeInTheDocument();
    } finally { await act(async () => pending.release()); }
    await screen.findByLabelText("Channel 2 visible");
    expect(f.state().state).toEqual(current);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves the inspector open if new input supersedes a pending return to 2D", async () => {
    const f = fixture(); await openVolume(f);
    const pending = f.holdSave();
    fireEvent.click(screen.getByRole("button", { name: "Move mock crosshair" }));
    pointerClick(screen.getByRole("button", { name: "2D image" }));
    try {
      await waitFor(() => expect(pending.entered()).toBe(true));
      fireEvent.keyDown(window, { key: "Escape" });
    } finally { await act(async () => pending.release()); }
    await waitFor(() => expect(screen.getByRole("button", { name: "2D image" })).toBeEnabled());
    expect(screen.getByLabelText("Mock volume renderer ready")).toBeInTheDocument();
    expect(await screen.findByText(/local volume view changed/i)).toBeVisible();
  });

  it("keeps the channel re-enabled in 2D while restoring the rest of the saved 3D scene", async () => {
    const f = fixture();
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    await screen.findByLabelText(`Image viewer: ${first.name}`);
    fireEvent.click(screen.getByLabelText("Channel 2 visible"));
    fireEvent.click(screen.getByRole("button", { name: "3D volume" }));
    await waitFor(() => expect(f.state().state?.channels).toEqual([0, 1]));
    fireEvent.click(screen.getByRole("button", { name: "Hide mock Reference" }));
    await waitFor(() => expect(f.state().state?.channels).toEqual([0]));
    fireEvent.click(screen.getByRole("button", { name: "Move mock crosshair" }));
    fireEvent.click(screen.getByRole("button", { name: "2D image" }));
    const reference = await screen.findByLabelText("Channel 2 visible");
    expect(reference).not.toBeChecked();
    const saved = f.state();
    expect(saved.state?.crosshair_source_xyz).toEqual([11, 3, 1]);
    renderers.get(first.id)!.snapshot.state = scene(); // Newly mounted renderer starts at the fitted pose.
    fireEvent.click(reference);
    expect(reference).toBeChecked();
    const priorCalls = f.execute.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "3D volume" }));
    await waitFor(() => expect(f.state().revision).toBeGreaterThan(saved.revision));
    const expected = { ...saved.state, channels: [0, 1] };
    expect(f.state().state).toEqual(expected);
    expect(renderers.get(first.id)!.snapshot.state).toEqual(expected);
    expect(f.execute.mock.calls.slice(priorCalls).filter(([op]) => op === "viewer_volume")
      .map(([, request]) => request.channel_indices)).toEqual([[0, 1]]);
  });

  it("restores exact saved scene channels on cold open without a new visibility edit", async () => {
    const f = fixture();
    const saved = { ...scene(), channels: [1], t: 1 };
    await f.execute("save_volume_view", { source_id: first.id, expected_revision: 0, expected_display_revision: 0, state: saved });
    await openVolume(f);
    expect(renderers.get(first.id)!.appliedStates).toEqual([saved]);
    expect(f.state().state).toEqual(saved);
    const time = screen.getByRole("slider", { name: "Volume time frame" });
    expect(time).toHaveValue("1");
    expect(document.querySelector(".workbench-status-grid")).toHaveTextContent("T 2/2");
    const before = f.execute.mock.calls.length;
    fireEvent.change(time, { target: { value: "0" } });
    await waitFor(() => expect(f.execute.mock.calls.slice(before).filter(([op]) => op === "viewer_volume")
      .map(([, request]) => [request.t, request.channel_indices])).toEqual([[0, [1]]]));
    expect(time).toHaveValue("0");
  });

  it("hydrates a newly published exact child once before acknowledging its rendered scene without reloading raw input", async () => {
    const f = fixture(); await openVolume(f);
    const initialReads = vi.mocked(f.api.getSnapshot).mock.calls.length;
    const initialRaw = f.execute.mock.calls.filter(([op]) => op === "viewer_volume").length;
    const previous = f.state().revision;
    f.publishExternalChild(study => {
      const wire = structuredClone(agentSessions) as ResearchAgentSessionsSnapshot;
      study.agent_sessions = { ...wire, status: "connected_idle", pending_approval_count: 0, approvals: [], events: [],
        sessions: [{ ...wire.sessions[0], state: "connected_idle", current_operation: null, recent_result_ids: [], active_approval_id: null }] };
    });
    const target = structuredClone(renderers.get(first.id)!.snapshot.state); target.result = childBinding;
    await act(async () => f.queueAgentSet(target));
    await waitFor(() => expect(f.requestStatus()).toBe("complete"));
    expect(f.api.getSnapshot).toHaveBeenCalledTimes(initialReads + 1);
    expect(f.execute.mock.calls.filter(([op]) => op === "volume_view_request_apply")).toHaveLength(1);
    expect(f.execute.mock.calls.filter(([op]) => op === "viewer_volume")).toHaveLength(initialRaw);
    expect(f.execute).toHaveBeenCalledWith("volume_labels", expect.objectContaining({ result_id: child.id, revision_hash: child.revision_hash }));
    expect(f.state().revision).toBe(previous + 1);
    expect(renderers.get(first.id)!.appliedStates).toEqual([target]);
    expect(screen.getByRole("button", { name: /External correction/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("No active agent")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agent session status" })).toHaveTextContent("MCP connected and idle");
  });

  it.each(["absent", "revision", "source", "fingerprint", "source-record", "project"] as const)("refuses a hydrated child with %s mismatch after the scene CAS", async (invalid) => {
    const f = fixture(); await openVolume(f);
    const initialReads = vi.mocked(f.api.getSnapshot).mock.calls.length;
    f.publishExternalChild(study => {
      if (invalid === "absent") study.results = [];
      else if (invalid === "revision") study.results[0].revision_hash = "0".repeat(64);
      else if (invalid === "source") study.results[0].source_id = second.id;
      else if (invalid === "fingerprint") study.results[0].source_sha256 = second.sha256;
      else if (invalid === "source-record") study.sources[0].sha256 = second.sha256;
      else study.project.project_id = "0".repeat(32);
    });
    const target = structuredClone(renderers.get(first.id)!.snapshot.state); target.result = childBinding;
    await act(async () => f.queueAgentSet(target));
    await waitFor(() => expect(f.requestStatus()).toBe("failed"));
    expect(f.api.getSnapshot).toHaveBeenCalledTimes(initialReads + 1);
    expect(f.state().state).toEqual(target); // Durable apply is not a rendered acknowledgment.
    expect(f.execute.mock.calls.filter(([op]) => op === "volume_view_request_complete")).toHaveLength(0);
    expect(renderers.get(first.id)!.appliedStates).toEqual([]);
    expect(screen.queryByRole("button", { name: /External correction/ })).not.toBeInTheDocument();
  });

  it.each(["human", "document"] as const)("refuses hydration when the %s context changes during the authoritative read", async (change) => {
    const f = fixture(), mounted = await openVolume(f);
    const renderer = renderers.get(first.id)!;
    f.publishExternalChild(); const pending = f.holdSnapshot();
    const target = structuredClone(renderer.snapshot.state); target.result = childBinding;
    await act(async () => f.queueAgentSet(target));
    await waitFor(() => expect(pending.entered()).toBe(true));
    try {
      if (change === "human") fireEvent.keyDown(window, { key: "Shift" });
      else {
        mounted.unmount();
        render(<ResearchWorkbench key="replacement-study" api={fixture().api} onBack={vi.fn()} />);
      }
    } finally { await act(async () => pending.release()); }
    await waitFor(() => expect(f.requestStatus()).toBe("failed"));
    expect(f.execute.mock.calls.filter(([op]) => op === "volume_view_request_complete")).toHaveLength(0);
    expect(renderer.appliedStates).toEqual([]);
    expect(screen.queryByRole("button", { name: /External correction/ })).not.toBeInTheDocument();
  });

  it("persists the latest local label controls when their debounce joins a superseded save", async () => {
    const f = fixture(); await openVolume(f);
    const renderer = renderers.get(first.id)!;
    const pending = f.holdSave();
    await act(async () => {
      renderer.snapshot.liveEpoch++;
      renderer.snapshot.state.labels.selected_only = true;
      renderer.changed?.();
    });
    await waitFor(() => expect(pending.entered()).toBe(true));
    await act(async () => {
      // Renderer state can advance without another workbench pointer event.
      renderer.snapshot.liveEpoch++;
      renderer.snapshot.state.labels.opacity = .7;
      renderer.changed?.();
      // Let the second 350ms debounce join the older unresolved native write.
      await new Promise(resolve => setTimeout(resolve, 400));
    });
    await act(async () => pending.release());
    await waitFor(() => expect(f.state().state?.labels).toEqual({ visible: false, selected_only: true, opacity: .7 }));
    expect(renderer.snapshot.state.labels).toEqual(f.state().state?.labels);
    expect(renderer.appliedStates).toEqual([]);
    expect(screen.queryByRole("button", { name: "Retry shared view" })).not.toBeInTheDocument();
  });

  it.each(["Detach image", "Restore image windows"])("saves the current 3D scene before %s and freezes the handoff", async name => {
    const f = fixture();
    const opening = gate();
    const handoff = vi.fn(async () => { await opening.wait(); return { views: [] }; });
    window.lociImageWindows = { open: handoff, restore: handoff } as unknown as Window["lociImageWindows"];
    try {
      await openVolume(f);
      const renderer = renderers.get(first.id)!;
      const pending = f.holdSave();
      act(() => {
        renderer.snapshot.liveEpoch++;
        renderer.snapshot.state.labels.opacity = .37;
        renderer.changed?.();
      });
      await act(async () => { pointerClick(screen.getByRole("button", { name })); });
      try {
        await waitFor(() => expect(pending.entered()).toBe(true));
        expect(handoff).not.toHaveBeenCalled();
      } finally { await act(async () => pending.release()); }
      await waitFor(() => expect(handoff).toHaveBeenCalledOnce());
      expect(f.state().state?.labels.opacity).toBe(.37);
      expect(screen.getByRole("button", { name })).toBeDisabled();
      await act(async () => opening.release());
      await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    } finally { opening.release(); delete window.lociImageWindows; }
  });

  it("drains an unchanged boundary snapshot after its pointer click supersedes an older autosave", async () => {
    const f = fixture(); await openVolume(f);
    const { renderer, pending } = await holdOlderAutosave(f);
    renderer.snapshot.liveEpoch++; renderer.snapshot.state.labels.opacity = .7;
    const boundaryState = structuredClone(renderer.snapshot.state);
    await act(async () => { pointerClick(screen.getByRole("button", { name: "Add images…" })); });
    try { expect(f.openImages).not.toHaveBeenCalled(); }
    finally { await act(async () => pending.release()); }
    await waitFor(() => expect(f.openImages).toHaveBeenCalledOnce());
    expect(f.state().state).toEqual(boundaryState);
    expect(renderer.snapshot.state).toEqual(boundaryState);
    const saved = f.events.filter(event => event.startsWith(`scene-saved:${first.id}:`));
    expect(saved.length).toBeGreaterThanOrEqual(3); // initial, older A, current boundary B
    expect(f.events.indexOf(saved.at(-1)!)).toBeLessThan(f.events.indexOf("native-open-images"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry shared view" })).not.toBeInTheDocument();
  });

  it.each(["human-input", "renderer-generation"] as const)("blocks a boundary snapshot changed by later %s while joining an older save", async (change) => {
    const f = fixture(); await openVolume(f);
    const { renderer, pending } = await holdOlderAutosave(f);
    renderer.snapshot.liveEpoch++; renderer.snapshot.state.labels.opacity = .7;
    await act(async () => { pointerClick(screen.getByRole("button", { name: "Add images…" })); });
    expect(f.openImages).not.toHaveBeenCalled();
    if (change === "human-input") {
      // The boundary's initiating click is accepted; this distinct later intent is not.
      fireEvent.keyDown(window, { key: "ArrowRight" });
      renderer.snapshot.liveEpoch++; renderer.snapshot.state.labels.opacity = .9;
    } else renderer.snapshot.rendererGeneration++;
    await act(async () => pending.release());
    await screen.findByRole("alert");
    expect(f.openImages).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Active image")).toHaveTextContent(first.name);
    expect(renderer.snapshot.state.labels.opacity).toBe(change === "human-input" ? .9 : .7);
    expect(renderer.appliedStates).toEqual([]);
  });

  it("blocks later human input after the boundary snapshot retry has started saving", async () => {
    const f = fixture(); await openVolume(f);
    const { renderer, pending: olderSave } = await holdOlderAutosave(f);
    renderer.snapshot.liveEpoch++; renderer.snapshot.state.labels.opacity = .7;
    await act(async () => { pointerClick(screen.getByRole("button", { name: "Add images…" })); });
    const boundarySave = f.holdSave();
    await act(async () => olderSave.release());
    try {
      await waitFor(() => expect(boundarySave.entered()).toBe(true));
      expect(f.openImages).not.toHaveBeenCalled();
      fireEvent.keyDown(window, { key: "ArrowRight" });
      renderer.snapshot.liveEpoch++; renderer.snapshot.state.labels.opacity = .9;
    } finally { await act(async () => boundarySave.release()); }
    await screen.findByRole("alert");
    expect(f.openImages).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Active image")).toHaveTextContent(first.name);
    expect(renderer.snapshot.state.labels.opacity).toBe(.9);
    expect(renderer.appliedStates).toEqual([]);
  });

  it.each(["scene", "display"] as const)("does not retry a durable %s CAS conflict while draining a boundary snapshot", async (conflict) => {
    const f = fixture(); await openVolume(f);
    const { renderer, pending } = await holdOlderAutosave(f);
    const writesBeforeBoundary = f.execute.mock.calls.filter(([op]) => op === "save_volume_view").length;
    renderer.snapshot.liveEpoch++; renderer.snapshot.state.labels.opacity = .7;
    await act(async () => { pointerClick(screen.getByRole("button", { name: "Add images…" })); });
    if (conflict === "scene") f.externalSceneEdit(); else f.externalDisplayEdit();
    const externalState = f.state();
    await act(async () => pending.release());
    expect(await screen.findByRole("alert")).toHaveTextContent(/Review the current revision/);
    expect(f.openImages).not.toHaveBeenCalled();
    expect(f.state()).toEqual(externalState);
    expect(f.execute.mock.calls.filter(([op]) => op === "save_volume_view")).toHaveLength(writesBeforeBoundary);
    expect(renderer.snapshot.state.labels.opacity).toBe(.7);
    expect(renderer.appliedStates).toEqual([]);
  });

  it("commits a pending scene before selecting another source", async () => {
    const f = fixture(); await openVolume(f);
    fireEvent.click(screen.getByRole("button", { name: "Move mock crosshair" }));
    const pending = f.holdSave();
    fireEvent.click(screen.getByRole("button", { name: /Second volume/ }));
    try {
      await waitFor(() => expect(pending.entered()).toBe(true));
      expect(screen.getByLabelText("Active image")).toHaveTextContent(first.name);
      expect(f.events).not.toContain(`source-defaults:${second.id}`);
    } finally { await act(async () => pending.release()); }
    await waitFor(() => expect(screen.getByLabelText("Active image")).toHaveTextContent(second.name));
    await waitFor(() => expect(f.events).toContain(`source-defaults:${second.id}`));
    expect(f.state().state?.crosshair_source_xyz).toEqual([11, 3, 1]);
    expect(f.events.indexOf(`scene-saved:${first.id}:2`)).toBeLessThan(f.events.indexOf(`source-defaults:${second.id}`));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["open-images", "close-source"] as const)("drains a pending scene before native %s despite workbench progress", async (boundary) => {
    const f = fixture(); await openVolume(f);
    fireEvent.click(screen.getByRole("button", { name: "Move mock crosshair" }));
    const pending = f.holdSave();
    const native = boundary === "open-images" ? f.openImages : f.updateWorkspace;
    fireEvent.click(screen.getByRole("button", { name: boundary === "open-images" ? "Add images…" : "Remove selected images" }));
    try {
      await waitFor(() => expect(pending.entered()).toBe(true));
      expect(native).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    } finally { await act(async () => pending.release()); }
    await waitFor(() => expect(native).toHaveBeenCalledOnce());
    expect(f.state().state?.crosshair_source_xyz).toEqual([11, 3, 1]);
    expect(f.events.indexOf(`scene-saved:${first.id}:2`)).toBeLessThan(f.events.indexOf(`native-${boundary}`));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["renderer", "pointer"] as const)("keeps a real %s gesture busy during native draining", async (busyKind) => {
    const f = fixture(); await openVolume(f);
    const previous = f.state().revision;
    if (busyKind === "renderer") renderers.get(first.id)!.snapshot.busy = true;
    else beginPointer();
    fireEvent.click(screen.getByRole("button", { name: "Add images…" }));
    try {
      expect(await screen.findByRole("alert")).toHaveTextContent("Finish the active 3D interaction");
      expect(f.openImages).not.toHaveBeenCalled(); expect(f.state().revision).toBe(previous);
      expect(screen.getByLabelText("Active image")).toHaveTextContent(first.name);
    } finally { renderers.get(first.id)!.snapshot.busy = false; if (busyKind === "pointer") endPointer(); }
  });

  it("waits for the source display and saves a 3D edit before immediate source navigation", async () => {
    const f = fixture();
    const defaults = gate();
    const execute = f.api.execute;
    f.api.execute = vi.fn(async (operation, request, options) => {
      if (operation === "viewer_defaults" && request.source_id === first.id) await defaults.wait();
      return execute(operation, request, options);
    });
    render(<ResearchWorkbench api={f.api} onBack={vi.fn()} />);
    const open = await screen.findByRole("button", { name: "3D volume" });
    try {
      await waitFor(() => expect(defaults.entered()).toBe(true));
      expect(open).toBeDisabled();
      fireEvent.click(open);
      expect(f.execute).not.toHaveBeenCalledWith("viewer_volume", expect.anything());
    } finally {
      await act(async () => defaults.release());
    }
    await waitFor(() => expect(open).toBeEnabled());
    const next = screen.getByRole("button", { name: /Second volume/ });
    fireEvent.click(open);
    const renderer = await screen.findByLabelText("Mock volume renderer ready");
    await waitFor(() => expect(renderers.get(first.id)!.changed).toBeTypeOf("function"));
    expect(f.state().revision).toBe(0);
    fireEvent.click(within(renderer).getByRole("button", { name: "Move mock crosshair" }));
    fireEvent.click(next);
    await waitFor(() => expect(screen.getByLabelText("Active image")).toHaveTextContent(second.name));
    await waitFor(() => expect(f.events).toContain(`source-defaults:${second.id}`));
    expect(f.state().state?.crosshair_source_xyz).toEqual([11, 3, 1]);
    const saved = f.events.indexOf(`scene-saved:${first.id}:1`);
    expect(saved).toBeGreaterThanOrEqual(0);
    expect(saved).toBeLessThan(f.events.indexOf(`source-defaults:${second.id}`));
    expect(f.execute).not.toHaveBeenCalledWith("viewer_volume", expect.objectContaining({ source_id: second.id }));
  });

  it("awaits in-flight scene initialization before entering a native picker", async () => {
    const f = fixture(); const pending = f.holdRead();
    await openVolume(f, false);
    await waitFor(() => expect(pending.entered()).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Add images…" }));
    try {
      expect(f.openImages).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    } finally { await act(async () => pending.release()); }
    await waitFor(() => expect(f.openImages).toHaveBeenCalledOnce());
    expect(f.state().revision).toBeGreaterThan(0);
    expect(f.events.indexOf(`scene-saved:${first.id}:1`)).toBeLessThan(f.events.indexOf("native-open-images"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("keeps an agent scene edit on the ready payload without clearing or reloading identical inputs", async () => {
    const f = fixture(); await openVolume(f);
    const initialRequests = f.execute.mock.calls.filter(([op]) => op === "viewer_volume").length;
    const unexpectedReload = f.holdRawVolume();
    const target = structuredClone(renderers.get(first.id)!.snapshot.state);
    target.crosshair_source_xyz = [46, 34, 1]; target.labels.opacity = 0.65;
    try {
      await act(async () => { f.queueAgentSet(target); });
      await waitFor(() => expect(f.requestStatus()).toBe("complete"));
      expect(unexpectedReload.entered()).toBe(false);
      expect(f.execute.mock.calls.filter(([op]) => op === "viewer_volume")).toHaveLength(initialRequests);
      expect(renderers.get(first.id)!.snapshot.state).toEqual(target);
      expect(renderers.get(first.id)!.appliedStates).toEqual([target]);
      expect(screen.queryByText(/The volume renderer is unavailable/)).not.toBeInTheDocument();
    } finally { await act(async () => unexpectedReload.release()); }
  });

  it("waits for genuinely changed agent scene time and channels before applying or acknowledging", async () => {
    const f = fixture(); await openVolume(f);
    const load = f.holdRawVolume();
    const target = structuredClone(renderers.get(first.id)!.snapshot.state); target.t = 1; target.channels = [1];
    await act(async () => { f.queueAgentSet(target); });
    try {
      await waitFor(() => expect(load.entered()).toBe(true));
      expect(f.requestStatus()).toBe("applying");
      expect(renderers.get(first.id)!.appliedStates).toEqual([]);
      expect(f.execute).toHaveBeenCalledWith("viewer_volume", expect.objectContaining({ t: 1, channel_indices: [1] }));
    } finally { await act(async () => load.release()); }
    await waitFor(() => expect(f.requestStatus()).toBe("complete"));
    expect(renderers.get(first.id)!.appliedStates).toEqual([target]);
    expect(renderers.get(first.id)!.snapshot.state.t).toBe(1);
    expect(renderers.get(first.id)!.snapshot.state.channels).toEqual([1]);
  });

});
