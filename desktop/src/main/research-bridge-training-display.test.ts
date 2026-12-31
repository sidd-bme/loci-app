// @vitest-environment node

import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  save: vi.fn(),
  children: [] as MockChild[],
  userData: "",
}));

class MockChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly writes: Array<{ id: string; method: string; params: Record<string, unknown> }> = [];
  killed = false;

  constructor() {
    super();
    this.stdin.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        if (line.trim()) this.writes.push(JSON.parse(line));
      }
    });
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }

  respond(result: unknown, writeIndex = this.writes.length - 1): void {
    const request = this.writes[writeIndex];
    this.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`);
  }
}

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: () => state.userData,
    getVersion: () => "0.1.0",
  },
  dialog: { showSaveDialog: state.save, showOpenDialog: vi.fn(), showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
  clipboard: { writeText: vi.fn() },
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) =>
      state.handlers.set(name, fn),
  },
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn(() => {
      const child = new MockChild();
      state.children.push(child);
      return child;
    }),
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    existsSync: vi.fn((target: Parameters<typeof actual.existsSync>[0]) =>
      String(target).endsWith("python") || String(target).endsWith("python.exe")
        ? true
        : actual.existsSync(target),
    ),
  };
});

import { ResearchBridge } from "./research-bridge";

const call = (name: string, ...args: unknown[]) =>
  state.handlers.get(`loci-research:${name}`)!({}, ...args);

function emptySnapshot(title = "Study") {
  return {
    project: { title },
    sources: [],
    results: [],
    samples: [],
    recipes: [],
    jobs: [],
  };
}

describe("ResearchBridge training_display lifecycle (N-11 / N-05)", () => {
  let root: string;
  let bridge: ResearchBridge;

  beforeEach(async () => {
    vi.useFakeTimers();
    state.handlers.clear();
    state.children.length = 0;
    state.save.mockReset();
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loci-training-display-")));
    state.userData = root;
    bridge = new ResearchBridge();
    bridge.register(() => undefined);
  });

  afterEach(async () => {
    bridge.forceDispose();
    vi.useRealTimers();
    for (const child of state.children) {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }
    await fs.rm(root, { recursive: true, force: true });
  });

  async function createStudy(name: string): Promise<string> {
    const studyPath = path.join(root, `${name}.loci-study`);
    state.save.mockResolvedValueOnce({ canceled: false, filePath: studyPath });
    const createPromise = call("create");
    await vi.waitFor(() => {
      const control = state.children.find((c) =>
        c.writes.some((w) => w.method === "research_create" && w.params.path === studyPath),
      );
      expect(control).toBeDefined();
    });
    const control = state.children.find((c) =>
      c.writes.some((w) => w.method === "research_create" && w.params.path === studyPath),
    )!;
    await fs.mkdir(studyPath, { mode: 0o700 });
    await fs.writeFile(path.join(studyPath, "study.sqlite3"), "engine-study");
    control.respond(emptySnapshot(name));
    await createPromise;
    return studyPath;
  }

  it("keeps the compute worker alive for the 15-minute training_display TTL, retires cleanly at expiry, and refuses stale detail safely", async () => {
    await createStudy("Alpha");
    const token = "a".repeat(32);

    const previewPromise = call("execute", "training_field", {
      result_id: "b".repeat(32),
      revision_hash: "c".repeat(64),
      include_detail: true,
    });
    const compute = state.children.at(-1)!;
    expect(compute.writes[0].params.operation).toBe("training_field");
    compute.respond({ detail: { token, width: 1024, height: 1024, side: 512 } });
    await previewPromise;

    // Past the normal 60 s idle timeout, compute MUST stay alive while the 15-min token is valid.
    await vi.advanceTimersByTimeAsync(65_000);
    expect(compute.killed).toBe(false);

    // At 5 minutes, training_detail succeeds on the same compute worker generation.
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(compute.killed).toBe(false);
    const detailPromise = call("execute", "training_detail", { token, x: 256, y: 256 });
    expect(compute.writes.at(-1)!.params.operation).toBe("training_detail");
    compute.respond({ token, x: 0, y: 0, width: 512, height: 512, layers: ["data:image/png;base64,AA=="] });
    await expect(detailPromise).resolves.toMatchObject({ token });

    // Still alive just before 15 minutes from preview creation.
    await vi.advanceTimersByTimeAsync(9 * 60_000 + 54_000);
    expect(compute.killed).toBe(false);

    // At 15 minutes from preview creation (and >60 s since last detail call), compute retires quietly.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(compute.killed).toBe(true);

    // Stale training_detail is refused safely WITHOUT spawning a fresh compute worker.
    const countBefore = state.children.length;
    await expect(call("execute", "training_detail", { token, x: 256, y: 256 }))
      .rejects.toThrow("This preview expired. Preview the same field again to inspect it.");
    expect(state.children.length).toBe(countBefore);

    // Stale training_release returns { released: false } WITHOUT spawning a fresh compute worker.
    await expect(call("execute", "training_release", { token }))
      .resolves.toEqual({ released: false });
    expect(state.children.length).toBe(countBefore);
  });

  it("drops the 15-minute hold on training_release and retires promptly without respawning when already past idle timeout", async () => {
    await createStudy("Release");
    const token1 = "d".repeat(32);

    // Case 1: Released within 60 s -> forwards training_release to warm worker, then retires after 60 s.
    const preview1 = call("execute", "training_view", {
      review_id: "e".repeat(32),
      review_sha256: "f".repeat(64),
      field_id: "1".repeat(32),
      include_detail: true,
    });
    const compute1 = state.children.at(-1)!;
    compute1.respond({ detail: { token: token1, width: 512, height: 512, side: 512 } });
    await preview1;

    await vi.advanceTimersByTimeAsync(20_000);
    expect(compute1.killed).toBe(false);

    const release1 = call("execute", "training_release", { token: token1 });
    expect(compute1.writes.at(-1)!.params.operation).toBe("training_release");
    compute1.respond({ released: true });
    await expect(release1).resolves.toEqual({ released: true });

    await vi.advanceTimersByTimeAsync(59_999);
    expect(compute1.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(compute1.killed).toBe(true);

    // Case 2: Released after >60 s idle -> clearing the hold retires immediately without respawning.
    const token2 = "9".repeat(32);
    const preview2 = call("execute", "training_view", {
      review_id: "e".repeat(32),
      review_sha256: "f".repeat(64),
      field_id: "1".repeat(32),
      include_detail: true,
    });
    const compute2 = state.children.at(-1)!;
    compute2.respond({ detail: { token: token2, width: 512, height: 512, side: 512 } });
    await preview2;

    await vi.advanceTimersByTimeAsync(120_000);
    expect(compute2.killed).toBe(false);

    const childrenBefore = state.children.length;
    await expect(call("execute", "training_release", { token: token2 }))
      .resolves.toEqual({ released: true });
    expect(compute2.killed).toBe(true);
    expect(state.children.length).toBe(childrenBefore);
  });

  it("retires an idle training_display worker immediately on study switch and refuses stale tokens", async () => {
    await createStudy("First");
    const token = "2".repeat(32);

    const previewPromise = call("execute", "training_predict", {
      model_id: "3".repeat(32),
      include_detail: true,
    });
    const compute = state.children.at(-1)!;
    compute.respond({ detail: { token, width: 512, height: 512, side: 512 } });
    await previewPromise;
    expect(compute.killed).toBe(false);

    // Switching studies releases the old study's training_display memory immediately when idle.
    await createStudy("Second");
    expect(compute.killed).toBe(true);

    // A stale training_detail from the previous study is refused safely without spawning compute.
    const countBefore = state.children.length;
    await expect(call("execute", "training_detail", { token, x: 10, y: 10 }))
      .rejects.toThrow("This preview expired. Preview the same field again to inspect it.");
    expect(state.children.length).toBe(countBefore);
  });

  it("keeps non-detail compute requests on the 60 s idle timeout and refuses detail after unexpected worker exit", async () => {
    await createStudy("ShortIdle");

    // Non-detail compute operation must NOT retain the compute child for 15 minutes.
    const originalPromise = call("execute", "training_original", {});
    const compute1 = state.children.at(-1)!;
    compute1.respond({ ready: true });
    await originalPromise;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(compute1.killed).toBe(true);

    // Unexpected compute exit invalidates an active training_display token cleanly.
    const token = "4".repeat(32);
    const previewPromise = call("execute", "training_field", {
      result_id: "5".repeat(32),
      revision_hash: "6".repeat(64),
      include_detail: true,
    });
    const compute2 = state.children.at(-1)!;
    compute2.respond({ detail: { token, width: 512, height: 512, side: 512 } });
    await previewPromise;

    compute2.emit("exit", 1, null);
    const countBefore = state.children.length;
    await expect(call("execute", "training_detail", { token, x: 10, y: 10 }))
      .rejects.toThrow("This preview expired. Preview the same field again to inspect it.");
    expect(state.children.length).toBe(countBefore);
  });

  it("drains a queued durable training_freeze write on the compute worker during dispose (N-05)", async () => {
    await createStudy("Drain");

    const readPromise = call("execute", "training_original", {});
    const freezePromise = call("execute", "training_freeze", { name: "Dataset 1" });
    const compute = state.children.at(-1)!;
    expect(compute.writes.map((w) => w.params.operation)).toEqual(["training_original", "training_freeze"]);

    let disposed = false;
    const disposal = bridge.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    expect(disposed).toBe(false);
    expect(compute.killed).toBe(false);

    compute.respond({ ready: true }, 0);
    await expect(readPromise).resolves.toEqual({ ready: true });
    await Promise.resolve();
    expect(disposed).toBe(false);
    expect(compute.killed).toBe(false);

    compute.respond({ id: "7".repeat(32) }, 1);
    await expect(freezePromise).resolves.toEqual({ id: "7".repeat(32) });
    await disposal;
    expect(disposed).toBe(true);
    expect(compute.killed).toBe(true);
  });
});
