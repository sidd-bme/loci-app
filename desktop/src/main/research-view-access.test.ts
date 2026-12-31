// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

import type { ImageViewTargetSnapshot } from "../shared/image-view-contracts";
import type { ResearchSnapshot } from "../shared/research-contracts";
import { ResearchViewAccess } from "./research-view-access";

const SOURCE_ID = "a".repeat(32);
const SOURCE_SHA = "b".repeat(64);
const RESULT_ID = "c".repeat(32);
const RESULT_REVISION = "d".repeat(64);

function target(result = false): ImageViewTargetSnapshot {
  return {
    viewId: "view-main-issued",
    sessionEpoch: "epoch-main-issued",
    generation: 0,
    sourceId: SOURCE_ID,
    sourceSha256: SOURCE_SHA,
    resultId: result ? RESULT_ID : null,
    resultRevisionHash: result ? RESULT_REVISION : null,
  };
}

function snapshot(): ResearchSnapshot {
  return {
    project: { title: "Study" },
    sources: [{ id: SOURCE_ID, name: "Source", sha256: SOURCE_SHA, metadata: {} }],
    results: [{
      id: RESULT_ID,
      source_id: SOURCE_ID,
      source_sha256: SOURCE_SHA,
      kind: "processed",
      created_at: "2026-09-20T00:00:00Z",
      revision_hash: RESULT_REVISION,
      object_count: 0,
    }],
    samples: [],
    recipes: [],
    displays: [],
    selections: [],
    jobs: [],
    operations: {},
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function harness(overrides: Partial<{
  project: string | null;
  epoch: number;
  switching: boolean;
  snapshot: (project: string) => Promise<ResearchSnapshot>;
  control: (project: string, operation: string, request: Record<string, unknown>) => Promise<unknown>;
  viewer: (
    project: string,
    operation: string,
    request: Record<string, unknown>,
    lane: string,
    scope: string,
  ) => Promise<unknown>;
}> = {}) {
  const state = {
    project: overrides.project === undefined ? "/private/Study.loci-study" : overrides.project,
    epoch: overrides.epoch ?? 1,
    switching: overrides.switching ?? false,
  };
  const snapshotCall = vi.fn(overrides.snapshot ?? (async () => snapshot()));
  const control = vi.fn(overrides.control ?? (async (_project, _operation, request) => ({
    source_id: request.source_id,
    source_sha256: SOURCE_SHA,
  })));
  const viewer = vi.fn(overrides.viewer ?? (async (_project, operation, request) => operation === "result_view"
    ? { result_id: request.result_id, revision_hash: RESULT_REVISION }
    : { source_id: request.source_id, source_sha256: SOURCE_SHA }));
  const cancel = vi.fn();
  const access = new ResearchViewAccess({
    documentState: () => ({ ...state }),
    snapshot: snapshotCall,
    executeControl: control,
    executeViewer: viewer,
    cancelViewerScope: cancel,
  });
  return { access, state, snapshotCall, control, viewer, cancel };
}

describe("main-only research image view access", () => {
  it("does not resolve or auto-open a study for the coordinator snapshot", async () => {
    const { access, snapshotCall } = harness({ project: null });
    await expect(access.getSnapshot()).rejects.toThrow("Create or open a study");
    expect(snapshotCall).not.toHaveBeenCalled();
  });

  it("uses the main-issued view ID as queue scope while preserving the renderer sub-lane", async () => {
    const { access, viewer } = harness();
    await expect(access.execute(
      target(),
      "viewer_tile",
      { source_id: SOURCE_ID, overview: true },
      { viewer_lane: "comparison_a" },
    )).resolves.toMatchObject({ source_id: SOURCE_ID, source_sha256: SOURCE_SHA });
    expect(viewer).toHaveBeenCalledWith(
      "/private/Study.loci-study",
      "viewer_tile",
      { source_id: SOURCE_ID, overview: true },
      "comparison_a",
      "view-main-issued",
    );
  });

  it("allows only read operations unless trusted main explicitly grants annotation", async () => {
    const { access, control } = harness();
    const annotation = {
      source_id: SOURCE_ID,
      source_sha256: SOURCE_SHA,
      expected_revision: 4,
      action: "undo",
    };
    await expect(access.execute(target(), "annotate_source", annotation)).rejects.toThrow(
      "not available",
    );
    await expect(access.execute(
      target(),
      "annotate_source",
      annotation,
      undefined,
      "annotate",
    )).resolves.toMatchObject({ source_id: SOURCE_ID, source_sha256: SOURCE_SHA });
    expect(control).toHaveBeenCalledWith(
      "/private/Study.loci-study",
      "annotate_source",
      annotation,
    );
    await expect(access.execute(
      target(),
      "annotate_source",
      { ...annotation, expected_revision: -1 },
      undefined,
      "annotate",
    )).rejects.toThrow("non-negative safe integer");
  });

  it("rejects path injection and target identity mismatches before engine access", async () => {
    const { access, snapshotCall } = harness();
    await expect(access.execute(target(), "viewer_tile", {
      source_id: SOURCE_ID,
      selection: { source_path: "/private/source.tif", project_id: "embedded" },
    })).rejects.toThrow("project or path field");
    await expect(access.execute(target(), "source_view", {
      source_id: "e".repeat(32),
    })).rejects.toThrow("does not match");
    expect(snapshotCall).not.toHaveBeenCalled();
  });

  it("verifies exact source and result revisions against the current engine snapshot", async () => {
    const wrongSource = snapshot();
    wrongSource.sources[0].sha256 = "f".repeat(64);
    const sourceAccess = harness({ snapshot: async () => wrongSource });
    await expect(sourceAccess.access.execute(target(), "source_view", {
      source_id: SOURCE_ID,
    })).rejects.toThrow("source is stale");
    expect(sourceAccess.control).not.toHaveBeenCalled();

    const stale = snapshot();
    stale.results[0].revision_hash = "e".repeat(64);
    const { access, viewer } = harness({ snapshot: async () => stale });
    await expect(access.execute(target(true), "result_view", {
      result_id: RESULT_ID,
      axis: "z",
    })).rejects.toThrow("result is stale");
    expect(viewer).not.toHaveBeenCalled();
  });

  it("rejects same-path document replacement during verification or execution", async () => {
    const verifying = deferred<ResearchSnapshot>();
    const first = harness({ snapshot: async () => verifying.promise });
    const firstRequest = first.access.execute(target(), "source_view", { source_id: SOURCE_ID });
    first.state.epoch += 1;
    verifying.resolve(snapshot());
    await expect(firstRequest).rejects.toThrow("study changed");
    expect(first.control).not.toHaveBeenCalled();

    const rendering = deferred<unknown>();
    const second = harness({ viewer: async () => rendering.promise });
    const secondRequest = second.access.execute(
      target(),
      "viewer_tile",
      { source_id: SOURCE_ID, overview: true },
    );
    await vi.waitFor(() => expect(second.viewer).toHaveBeenCalled());
    second.state.epoch += 1;
    rendering.resolve({ source_id: SOURCE_ID, source_sha256: SOURCE_SHA });
    await expect(secondRequest).rejects.toThrow("study changed");
  });

  it("does not dispatch when the captured target closes during snapshot verification", async () => {
    const verification = deferred<ResearchSnapshot>();
    const { access, control } = harness({ snapshot: async () => verification.promise });
    let current = true;
    const assertTargetCurrent = vi.fn(() => {
      if (!current) throw new Error("The captured image view has closed.");
    });
    const request = access.execute(
      target(),
      "annotate_source",
      {
        source_id: SOURCE_ID,
        source_sha256: SOURCE_SHA,
        expected_revision: 2,
        action: "undo",
      },
      undefined,
      "annotate",
      assertTargetCurrent,
    );
    current = false;
    verification.resolve(snapshot());
    await expect(request).rejects.toThrow("has closed");
    expect(assertTargetCurrent).toHaveBeenCalledTimes(2);
    expect(control).not.toHaveBeenCalled();
  });

  it("rejects sources that require relinking", async () => {
    const unavailable = snapshot();
    unavailable.sources[0].locator_state = "relink-required";
    const { access, viewer } = harness({ snapshot: async () => unavailable });
    await expect(access.execute(
      target(),
      "viewer_tile",
      { source_id: SOURCE_ID, overview: true },
    )).rejects.toThrow("source is stale");
    expect(viewer).not.toHaveBeenCalled();
  });

  it("skips enumeration of volume bytes while still checking length, identities and locations", async () => {
    const data_bytes = new Uint8Array(1024);
    const context = { source_id: SOURCE_ID, byte_length: data_bytes.length, data_bytes };
    const result = { context, focus: { ...context } };
    const { access } = harness({ viewer: async () => result });
    const read = () => access.execute(target(), "viewer_volume", { source_id: SOURCE_ID });
    const entries = vi.spyOn(Object, "entries");
    try {
      await expect(read()).resolves.toBe(result);
      expect(entries.mock.calls.some(([arg]) => arg === data_bytes)).toBe(false);
    } finally { entries.mockRestore(); }
    context.byte_length--;
    await expect(read()).rejects.toThrow("volume payload");
    context.byte_length++;
    result.focus.source_id = "d".repeat(32);
    await expect(read()).rejects.toThrow("response source_id");
    result.focus.source_id = SOURCE_ID;
    Object.assign(result.focus, { nested: { private_path: "/private" } });
    await expect(read()).rejects.toThrow("path field");
  });

  it("checks returned identities and cancels only the requested queue scope", async () => {
    const { access, cancel } = harness({
      viewer: async () => ({ source_id: "f".repeat(32), source_sha256: SOURCE_SHA }),
    });
    await expect(access.execute(
      target(),
      "viewer_tile",
      { source_id: SOURCE_ID, overview: true },
    )).rejects.toThrow("response source_id");
    access.cancel("view-main-issued");
    expect(cancel).toHaveBeenCalledOnce();
    expect(cancel.mock.calls[0][0]).toBe("view-main-issued");
    expect(cancel.mock.calls[0][1]).toBeInstanceOf(Error);
  });

  it("bypasses control snapshot for detached viewer reads and supports grouped Zarr tiles (N-02)", async () => {
    const blockedSnapshot = vi.fn(() => new Promise<ResearchSnapshot>(() => {}));
    const verifiedViewer = vi.fn(async (_project, _target, _op, req: Record<string, unknown>) => ({
      source_id: req.source_id,
      source_sha256: SOURCE_SHA,
    }));
    const zarrTiles = vi.fn(async () => ["data:image/png;base64,a", "data:image/png;base64,b"]);
    const state = { project: "/private/Study.loci-study", epoch: 1, switching: false };
    const access = new ResearchViewAccess({
      documentState: () => ({ ...state }),
      snapshot: blockedSnapshot,
      executeControl: vi.fn(),
      executeViewer: vi.fn(),
      executeViewerVerified: verifiedViewer,
      executeViewerZarrTiles: zarrTiles,
      cancelViewerScope: vi.fn(),
    });

    // Detached tile/histogram/volume complete immediately even while control snapshot is blocked.
    await expect(access.execute(
      target(),
      "viewer_tile",
      { source_id: SOURCE_ID, overview: true },
      { viewer_lane: "detached_a" },
    )).resolves.toMatchObject({ source_id: SOURCE_ID, source_sha256: SOURCE_SHA });
    expect(blockedSnapshot).not.toHaveBeenCalled();
    expect(verifiedViewer).toHaveBeenCalledWith(
      "/private/Study.loci-study",
      target(),
      "viewer_tile",
      { source_id: SOURCE_ID, overview: true },
      "detached_a",
      "view-main-issued",
    );

    // Grouped Zarr tiles verify target, route through viewer scope, and reject wrong source.
    const validGroup = {
      source_id: SOURCE_ID,
      source_sha256: SOURCE_SHA,
      channels: [{ channel: 0, low: 0, high: 255, gamma: 1, visible: true, color: "#ffffff", opacity: 1 }],
      selections: [
        { x: 0, y: 0, width: 64, height: 64, t: 0, z: 0, c: 0, level: 0 },
        { x: 64, y: 0, width: 64, height: 64, t: 0, z: 0, c: 0, level: 0 },
      ],
    };
    await expect(access.executeZarrTiles(target(), validGroup, "detached_a")).resolves.toEqual([
      "data:image/png;base64,a",
      "data:image/png;base64,b",
    ]);
    expect(zarrTiles).toHaveBeenCalledWith(
      "/private/Study.loci-study",
      target(),
      validGroup,
      "detached_a",
      "view-main-issued",
    );
    await expect(access.executeZarrTiles(target(), {
      ...validGroup,
      source_sha256: "f".repeat(64),
    }, "detached_a")).rejects.toThrow("does not match");
  });
});
