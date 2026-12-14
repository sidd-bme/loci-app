// @vitest-environment node

import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ResultHit, ResultPage, ResultQuery } from "../shared/result-search";
import { ViewerRequestSupersededError } from "./viewer-request-queue";

interface RecordedRequest {
  client: FakeWorkerClient;
  method: string;
  params: Record<string, unknown>;
  timeoutMs: number;
  marker: string;
  settled: boolean;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface FakeWorkerClient {
  readonly maxResponseLineBytes: number;
  readonly pending: Set<RecordedRequest>;
  disposed: boolean;
  rejectOnForceDispose: boolean;
  readonly request: ReturnType<typeof vi.fn>;
  readonly forceDispose: ReturnType<typeof vi.fn>;
}

const workerState = vi.hoisted(() => {
  const clients: FakeWorkerClient[] = [];
  const requests: RecordedRequest[] = [];
  const waiters = new Map<number, (request: RecordedRequest) => void>();

  class FakeEngineWorkerClient implements FakeWorkerClient {
    readonly maxResponseLineBytes: number;
    readonly pending = new Set<RecordedRequest>();
    disposed = false;
    rejectOnForceDispose = true;
    readonly request = vi.fn((method: string, params: Record<string, unknown>, timeoutMs = 180_000) => {
      if (this.disposed) {
        return Promise.reject(new Error("The Loci analysis engine is shutting down."));
      }
      let resolve!: (value: unknown) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<unknown>((accept, decline) => {
        resolve = accept;
        reject = decline;
      });
      const recorded: RecordedRequest = {
        client: this,
        method,
        params,
        timeoutMs,
        marker: String(params._cancel_marker ?? ""),
        settled: false,
        resolve: (value) => {
          if (recorded.settled) return;
          recorded.settled = true;
          this.pending.delete(recorded);
          resolve(value);
        },
        reject: (error) => {
          if (recorded.settled) return;
          recorded.settled = true;
          this.pending.delete(recorded);
          reject(error);
        },
      };
      this.pending.add(recorded);
      requests.push(recorded);
      const waiter = waiters.get(requests.length);
      if (waiter) {
        waiters.delete(requests.length);
        waiter(recorded);
      }
      return promise;
    });

    readonly forceDispose = vi.fn((reason = new Error("Loci was force-quit before a durable operation finished.")) => {
      this.disposed = true;
      if (!this.rejectOnForceDispose) return;
      for (const active of [...this.pending]) {
        active.reject(reason);
      }
    });

    constructor(maxResponseLineBytes = 64 * 1024 * 1024) {
      this.maxResponseLineBytes = maxResponseLineBytes;
      clients.push(this);
    }
  }

  return { clients, requests, waiters, FakeEngineWorkerClient };
});

vi.mock("./worker-client", () => ({
  EngineWorkerClient: workerState.FakeEngineWorkerClient,
}));

import { ResultSearchReader } from "./result-search-reader";

const PROJECT = "/tmp/study.loci-study";
const PROJECT_ID = "1".repeat(32);
const SOURCE_ID = "2".repeat(32);
const SHA = "a".repeat(64);
const ID_A = "a".repeat(32);
const ID_B = "b".repeat(32);
const ID_C = "c".repeat(32);

function makeQuery(query: string): ResultQuery {
  return {
    project_id: PROJECT_ID,
    source_id: null,
    visibility: "visible",
    disposition: "all",
    query,
    limit: 10,
    cursor: null,
  };
}

function makePage(hitId: string, label: string): ResultPage {
  const hit: ResultHit = {
    id: hitId,
    revision_hash: SHA,
    source_id: SOURCE_ID,
    source_sha256: SHA,
    kind: "segmentation",
    method_label: label,
    parent_id: null,
    created_at: "2026-12-14T00:00:00+00:00",
    disposition: "pending",
  };
  return {
    project_id: PROJECT_ID,
    workspace_revision: 1,
    window: SHA,
    items: [hit],
    next_cursor: null,
  };
}

function waitForRequest(count: number): Promise<RecordedRequest> {
  const existing = workerState.requests[count - 1];
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    workerState.waiters.set(count, resolve);
  });
}

describe("ResultSearchReader", () => {
  let reader: ResultSearchReader;

  beforeEach(() => {
    workerState.clients.length = 0;
    workerState.requests.length = 0;
    workerState.waiters.clear();
    reader = new ResultSearchReader();
  });

  afterEach(() => {
    reader.reset();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("supersedes a queued search via ViewerRequestQueue and runs only the latest request on the reused worker", async () => {
    const qA = makeQuery("alpha");
    const qB = makeQuery("beta");
    const qC = makeQuery("gamma");
    const pageA = makePage("3".repeat(32), "Alpha");
    const pageC = makePage("4".repeat(32), "Gamma");

    const first = reader.read(PROJECT, ID_A, qA, () => true);
    const reqA = await waitForRequest(1);
    expect(workerState.clients).toHaveLength(1);
    expect(workerState.clients[0].maxResponseLineBytes).toBe(128 * 1024);
    expect(reqA.method).toBe("research_result_search");
    expect(reqA.timeoutMs).toBe(0);
    expect(path.basename(reqA.marker)).toMatch(/^loci-result-search-/);
    expect(statSync(reqA.marker).isDirectory()).toBe(true);

    // Queueing B cancels A's active lease immediately (removing A's marker).
    const second = reader.read(PROJECT, ID_B, qB, () => true);
    expect(existsSync(reqA.marker)).toBe(false);
    expect(workerState.requests).toHaveLength(1);

    // Queueing C supersedes queued B in ViewerRequestQueue before B ever runs.
    const third = reader.read(PROJECT, ID_C, qC, () => true);
    await expect(second).rejects.toBeInstanceOf(ViewerRequestSupersededError);
    await expect(second).rejects.toThrow("View superseded by a newer request.");
    expect(workerState.requests).toHaveLength(1);

    // A late valid response for A is discarded and C drains next on the same worker.
    reqA.resolve(pageA);
    await expect(first).rejects.toThrow("Result search canceled.");

    const reqC = await waitForRequest(2);
    expect(workerState.clients).toHaveLength(1);
    expect(workerState.requests).toHaveLength(2);
    expect(reqC.client).toBe(workerState.clients[0]);
    expect(reqC.params).toEqual({ project: PROJECT, request: qC, _cancel_marker: reqC.marker });
    expect(reqC.marker).not.toBe(reqA.marker);
    expect(statSync(reqC.marker).isDirectory()).toBe(true);

    reqC.resolve(pageC);
    await expect(third).resolves.toEqual(pageC);
    expect(existsSync(reqC.marker)).toBe(false);
  });

  it("skips a canceled queued search without dispatching it and still arms idle close", async () => {
    vi.useFakeTimers();
    const first = reader.read(PROJECT, ID_A, makeQuery("alpha"), () => true);
    const reqA = await waitForRequest(1);

    const second = reader.read(PROJECT, ID_B, makeQuery("beta"), () => true);
    reader.cancel(ID_A); // Already superseded; canceling A does not affect anything.
    reader.cancel(ID_B); // Cancels the queued lease before it dequeues.

    const firstRejection = expect(first).rejects.toThrow("Result search canceled.");
    const secondRejection = expect(second).rejects.toThrow("Result search canceled.");
    reqA.resolve(makePage("3".repeat(32), "Alpha"));
    await Promise.all([firstRejection, secondRejection]);
    expect(workerState.requests).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(19_999);
    expect(workerState.clients[0].forceDispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(workerState.clients[0].forceDispose).toHaveBeenCalledTimes(1);
  });

  it("drops a synchronously superseded search before spawning a worker", async () => {
    const pageB = makePage("4".repeat(32), "Beta");
    const first = reader.read(PROJECT, ID_A, makeQuery("alpha"), () => true);
    const second = reader.read(PROJECT, ID_B, makeQuery("beta"), () => true);

    await expect(first).rejects.toThrow("Result search canceled.");
    const reqB = await waitForRequest(1);
    expect(workerState.clients).toHaveLength(1);
    expect(workerState.requests).toHaveLength(1);
    expect(reqB.params).toEqual({ project: PROJECT, request: makeQuery("beta"), _cancel_marker: reqB.marker });

    reqB.resolve(pageB);
    await expect(second).resolves.toEqual(pageB);
    expect(existsSync(reqB.marker)).toBe(false);
  });

  it("cleans up the cancel marker immediately on active cancellation and on worker errors", async () => {
    const first = reader.read(PROJECT, ID_A, makeQuery("alpha"), () => true);
    const reqA = await waitForRequest(1);
    expect(statSync(reqA.marker).isDirectory()).toBe(true);

    expect(() => reader.cancel("not-a-valid-id")).toThrow("Invalid result search identity.");
    await expect(reader.read(PROJECT, "not-a-valid-id", makeQuery("bad"), () => true))
      .rejects.toThrow("Invalid result search identity.");
    expect(existsSync(reqA.marker)).toBe(true);

    reader.cancel(ID_B);
    expect(existsSync(reqA.marker)).toBe(true);

    // Active cancellation deletes the marker before the worker replies.
    reader.cancel(ID_A);
    expect(existsSync(reqA.marker)).toBe(false);

    reqA.resolve(makePage("3".repeat(32), "Alpha"));
    await expect(first).rejects.toThrow("Result search canceled.");

    // A worker rejection also cleans up its marker directory on the reused worker.
    const second = reader.read(PROJECT, ID_B, makeQuery("beta"), () => true);
    const reqB = await waitForRequest(2);
    expect(workerState.clients).toHaveLength(1);
    expect(statSync(reqB.marker).isDirectory()).toBe(true);

    reqB.reject(new Error("SQLite read error."));
    await expect(second).rejects.toThrow("SQLite read error.");
    expect(existsSync(reqB.marker)).toBe(false);
  });

  it("rejects obsolete late responses when the caller stops being current in-flight or while queued", async () => {
    let currentA = true;
    const first = reader.read(PROJECT, ID_A, makeQuery("alpha"), () => currentA);
    const reqA = await waitForRequest(1);
    currentA = false;

    // Even a valid response is rejected once current() becomes false.
    reqA.resolve(makePage("3".repeat(32), "Alpha"));
    await expect(first).rejects.toThrow("Result search canceled.");
    expect(existsSync(reqA.marker)).toBe(false);

    // An obsolete response is rejected before page validation runs.
    let currentB = true;
    const second = reader.read(PROJECT, ID_B, makeQuery("beta"), () => currentB);
    const reqB = await waitForRequest(2);
    currentB = false;

    reqB.resolve({ invalid: true });
    await expect(second).rejects.toThrow("Result search canceled.");
    expect(existsSync(reqB.marker)).toBe(false);

    // A queued search whose current() flips false before dequeue never touches the worker.
    const third = reader.read(PROJECT, ID_A, makeQuery("gamma"), () => true);
    const reqC = await waitForRequest(3);
    let currentQueued = true;
    const fourth = reader.read(PROJECT, ID_C, makeQuery("delta"), () => currentQueued);
    currentQueued = false;

    const thirdRejection = expect(third).rejects.toThrow("Result search canceled.");
    const fourthRejection = expect(fourth).rejects.toThrow("Result search canceled.");
    reqC.resolve(makePage("4".repeat(32), "Gamma"));
    await Promise.all([thirdRejection, fourthRejection]);
    expect(workerState.requests).toHaveLength(3);
  });

  it("reuses an active worker across searches and closes it only after 20 seconds of idleness", async () => {
    vi.useFakeTimers();

    const first = reader.read(PROJECT, ID_A, makeQuery("alpha"), () => true);
    const reqA = await waitForRequest(1);
    expect(workerState.clients).toHaveLength(1);

    // Active searches are never terminated by the idle timer.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(workerState.clients[0].forceDispose).not.toHaveBeenCalled();

    const pageA = makePage("3".repeat(32), "Alpha");
    reqA.resolve(pageA);
    await expect(first).resolves.toEqual(pageA);

    // Starting another search before 20 s clears the idle timer and reuses the worker.
    await vi.advanceTimersByTimeAsync(19_999);
    expect(workerState.clients[0].forceDispose).not.toHaveBeenCalled();

    const second = reader.read(PROJECT, ID_B, makeQuery("beta"), () => true);
    const reqB = await waitForRequest(2);
    expect(workerState.clients).toHaveLength(1);
    expect(reqB.client).toBe(workerState.clients[0]);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(workerState.clients[0].forceDispose).not.toHaveBeenCalled();

    const pageB = makePage("4".repeat(32), "Beta");
    reqB.resolve(pageB);
    await expect(second).resolves.toEqual(pageB);

    // Exactly 20 s after the last search completes, the idle worker is force-disposed.
    await vi.advanceTimersByTimeAsync(19_999);
    expect(workerState.clients[0].forceDispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(workerState.clients[0].forceDispose).toHaveBeenCalledTimes(1);

    // A later search lazily starts a fresh worker process.
    const third = reader.read(PROJECT, ID_C, makeQuery("gamma"), () => true);
    const reqC = await waitForRequest(3);
    expect(workerState.clients).toHaveLength(2);
    expect(workerState.clients[1].maxResponseLineBytes).toBe(128 * 1024);
    expect(reqC.client).toBe(workerState.clients[1]);

    const pageC = makePage("5".repeat(32), "Gamma");
    reqC.resolve(pageC);
    await expect(third).resolves.toEqual(pageC);
  });

  it("shuts down active and queued work on reset, clears idle timers, and recovers on a fresh worker", async () => {
    vi.useFakeTimers();

    const active = reader.read(PROJECT, ID_A, makeQuery("alpha"), () => true);
    const reqA = await waitForRequest(1);
    const queued = reader.read(PROJECT, ID_B, makeQuery("beta"), () => true);
    expect(existsSync(reqA.marker)).toBe(false);

    const queuedRejection = expect(queued).rejects.toThrow("Result search canceled.");
    const activeRejection = expect(active).rejects.toThrow(
      "Loci was force-quit before a durable operation finished.",
    );

    reader.reset();
    expect(workerState.clients[0].forceDispose).toHaveBeenCalledTimes(1);

    // Immediately starting a new search after reset queues cleanly behind the
    // unwinding slot and launches a fresh worker once it drains.
    const recovered = reader.read(PROJECT, ID_C, makeQuery("gamma"), () => true);

    await Promise.all([queuedRejection, activeRejection]);

    const reqC = await waitForRequest(2);
    expect(workerState.clients).toHaveLength(2);
    expect(reqC.client).toBe(workerState.clients[1]);
    expect(workerState.requests).toHaveLength(2);

    const pageC = makePage("5".repeat(32), "Gamma");
    reqC.resolve(pageC);
    await expect(recovered).resolves.toEqual(pageC);

    // Explicit reset while idle cancels the pending idle timer and disposes once.
    await vi.advanceTimersByTimeAsync(10_000);
    reader.reset();
    reader.reset();
    expect(workerState.clients[1].forceDispose).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(workerState.clients[1].forceDispose).toHaveBeenCalledTimes(1);
  });

  it("rejects an active search that resolves late after reset without re-arming the idle timer", async () => {
    vi.useFakeTimers();

    const active = reader.read(PROJECT, ID_A, makeQuery("alpha"), () => true);
    const reqA = await waitForRequest(1);
    workerState.clients[0].rejectOnForceDispose = false;
    expect(statSync(reqA.marker).isDirectory()).toBe(true);

    reader.reset();
    expect(existsSync(reqA.marker)).toBe(false);
    expect(workerState.clients[0].forceDispose).toHaveBeenCalledTimes(1);

    reqA.resolve(makePage("3".repeat(32), "Alpha"));
    await expect(active).rejects.toThrow("Result search canceled.");

    await vi.advanceTimersByTimeAsync(30_000);
    expect(workerState.clients[0].forceDispose).toHaveBeenCalledTimes(1);

    const next = reader.read(PROJECT, ID_B, makeQuery("beta"), () => true);
    const reqB = await waitForRequest(2);
    expect(workerState.clients).toHaveLength(2);
    expect(reqB.client).toBe(workerState.clients[1]);

    const pageB = makePage("4".repeat(32), "Beta");
    reqB.resolve(pageB);
    await expect(next).resolves.toEqual(pageB);
  });
});
