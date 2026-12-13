// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SetupProgress } from "../shared/setup";
import { frameBytes, readRuntimeRelease, sha256, type RuntimeRelease } from "./runtime-catalog";
import { PackError, RuntimeStore } from "./runtime-pack";
// @ts-expect-error The standalone Node packer is JavaScript, outside the desktop TS project.
import { packRuntime, sealCatalog } from "../../scripts/pack-runtime.mjs";

const host = { platform: process.platform, arch: process.arch, build: 107 };
const windows = process.platform === "win32";
const binary = windows ? "loci-engine.exe" : "loci-engine";
const workerBytes = "synthetic worker, never executed";
const data = Buffer.alloc(frameBytes + 17, 42);
const expires = "2099-01-01T00:00:00Z";
const noop = () => {};
const probe = vi.fn(async (exe: string, signal: AbortSignal) => {
  signal.throwIfAborted();
  expect(await fs.readFile(exe, "utf8")).toBe(workerBytes);
});
let root: string, pack: string, trust: string, catalog: string;
let folder: string, cache: string, record: string, release: RuntimeRelease;

beforeAll(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loci-worker-pack-")));
  const worker = path.join(root, "fake worker");
  const internal = path.join(worker, "_internal");
  await fs.mkdir(internal, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(worker, binary), workerBytes, { mode: 0o700 });
  await fs.writeFile(path.join(internal, "data"), data);
  await fs.writeFile(path.join(internal, "empty"), "");
  if (!windows) await fs.symlink("data", path.join(internal, "alias"));
  const output = path.join(root, "offline pack");
  await packRuntime(worker, output, host, expires);
  pack = path.join(output, "local-torch.locipack");
  trust = await fs.readFile(path.join(output, "runtime-trust.json"), "utf8");
  catalog = await fs.readFile(path.join(output, "runtime-catalog.json"), "utf8");
});

beforeEach(() => {
  release = readRuntimeRelease(trust, catalog, host);
  folder = path.join(root, "private runtime");
  cache = path.join(folder, release.artifact.sha256 + ".locipack");
  record = path.join(folder, "selection.json");
  probe.mockReset();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(folder, { recursive: true, force: true });
});
afterAll(async () => { if (root) await fs.rm(root, { recursive: true, force: true }); });

function signed(value: RuntimeRelease) {
  const sealed = sealCatalog(value);
  return readRuntimeRelease(sealed.root, sealed.catalog, { ...host, build: value.build });
}

describe("signed worker distribution", () => {
  it("checks both the sealed catalog digest and the signature over the exact payload", () => {
    expect(() => readRuntimeRelease(trust, catalog + " ", host)).toThrow(/invalid/i);
    const envelope = JSON.parse(catalog);
    const signature = Buffer.from(envelope.signature, "base64");
    signature[0] ^= 1;
    const changed = JSON.stringify({ ...envelope, signature: signature.toString("base64") });
    const updatedRoot = JSON.stringify({ ...JSON.parse(trust), catalogSha256: sha256(changed) });
    expect(() => readRuntimeRelease(updatedRoot, changed, host)).toThrow(/signature/i);
  });

  it("binds the catalog to the platform, architecture, build and both generation floors", () => {
    for (const override of [
      { platform: windows ? "darwin" : "win32" }, { arch: host.arch === "arm64" ? "x64" : "arm64" },
      { build: host.build + 1 }, { minimumGeneration: release.generation + 1 },
    ]) expect(() => readRuntimeRelease(trust, catalog, { ...host, ...override })).toThrow(/incompatible/i);
    const newerRoot = JSON.stringify({ ...JSON.parse(trust), minimumGeneration: release.generation + 1 });
    expect(() => readRuntimeRelease(newerRoot, catalog, host)).toThrow(/incompatible/i);
  });

  it("rejects signed cycles, missing components and incompatible selections", () => {
    const torch = release.components.find(c => c.id === "local-torch")!;
    torch.requires.push("helper");
    expect(() => signed(release)).toThrow(/invalid/i);
    release.components.push({ id: "helper", requires: [torch.id], conflicts: [] });
    expect(() => signed(release)).toThrow(/invalid/i);
    release.components.pop();
    torch.requires.pop();
    torch.conflicts.push("core");
    expect(() => signed(release)).toThrow(/invalid/i);
  });

  it.each(["missing", "alias", "DATA"])("rejects an unresolved or indirect link to %s", link => {
    release.entries.push({ path: "_internal/other", link });
    expect(() => signed(release)).toThrow(/invalid/i);
  });

  it("requires an unambiguous entry table with contiguous offsets and exact totals", () => {
    const first = release.entries.find(entry => "offset" in entry)!;
    first.offset++;
    expect(() => signed(release)).toThrow(/invalid/i);
    first.offset--;
    release.artifact.installedBytes++;
    expect(() => signed(release)).toThrow(/invalid/i);
    release.artifact.installedBytes--;
    release.entries.push({ path: "_internal/DATA", link: "data" });
    expect(() => signed(release)).toThrow(/invalid/i);
  });
});

function store(value = release) { return new RuntimeStore(folder, value, probe); }
async function install() {
  const runtime = store();
  expect(await runtime.open()).toBeNull();
  await runtime.apply("offline", pack, noop);
  return runtime;
}

describe("offline worker setup", () => {
  it("round trips a multi-frame file and distinguishes selection from the running worker", async () => {
    const runtime = store();
    expect(await runtime.open()).toBeNull();
    const { installedBytes, sizeBytes } = release.artifact;
    const before = await runtime.info();
    expect(before).toMatchObject({ installed: false, cached: false, online: false, installedBytes, downloadBytes: sizeBytes });
    expect(installedBytes).toBe(data.length + Buffer.byteLength(workerBytes));
    const events: SetupProgress[] = [];
    const result = await runtime.apply("offline", pack, event => events.push(event));
    expect(result).toMatchObject({ installed: true, enabled: true, running: false, cached: true, issue: null });
    expect(result.requiredBytes).toBe(before.requiredBytes! - sizeBytes);
    expect(events.filter(e => e.received === e.total)).toEqual([
      { phase: "reading", received: sizeBytes, total: sizeBytes },
      { phase: "checking", received: sizeBytes, total: sizeBytes },
      { phase: "installing", received: installedBytes, total: installedBytes },
      { phase: "checking", received: installedBytes, total: installedBytes },
    ]);
    const exe = probe.mock.calls[0][0];
    expect(path.basename(exe)).toBe(binary);
    const internal = path.join(path.dirname(exe), "_internal");
    expect((await fs.readFile(path.join(internal, "data"))).equals(data)).toBe(true);
    expect((await fs.stat(path.join(internal, "empty"))).size).toBe(0);
    if (!windows) expect(await fs.readlink(path.join(internal, "alias"))).toBe("data");
    const restarted = store();
    expect(await restarted.open()).toBe(exe);
    expect(await restarted.apply("disable", null, noop)).toMatchObject({ enabled: false, running: true });
    const disabled = store();
    expect(await disabled.open()).toBeNull();
    expect(probe).toHaveBeenCalledTimes(2);
    expect(await disabled.apply("enable", null, noop)).toMatchObject({ enabled: true, running: false });
    expect(await store().open()).toBe(exe);
  });

  it("refuses a second setup task and cancels reading without publishing partial bytes", async () => {
    const runtime = store();
    await runtime.open();
    const pending = runtime.apply("offline", pack, event => {
      if (event.phase === "reading") runtime.cancel();
    });
    expect(runtime.busy()).toBe(true);
    await expect(runtime.apply("clear-cache", null, noop)).rejects.toThrow(/wait/i);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(runtime.busy()).toBe(false);
    expect(await fs.readdir(folder)).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
  });

  it.each(["archive", "expansion", "installed files"])("cancels at %s and can repair from cache after restart", async stage => {
    const runtime = store();
    await runtime.open();
    const expectedTotal = stage === "archive" ? release.artifact.sizeBytes : release.artifact.installedBytes;
    await expect(runtime.apply("offline", pack, ({ phase, received, total }) => {
      if (stage === "expansion" && phase === "installing") runtime.cancel();
      if (stage !== "expansion" && phase === "checking" && received === total && total === expectedTotal) runtime.cancel();
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(probe).not.toHaveBeenCalled();
    expect(await fs.readdir(folder)).toEqual([path.basename(cache)]);
    const reopened = store();
    expect(await reopened.open()).toBeNull();
    expect(await reopened.apply("repair", null, noop)).toMatchObject({ enabled: true, cached: true });
    expect(await store().open()).toBe(probe.mock.calls[0][0]);
  });

  it("reuses an intact slot when repairing and keeps its pin", async () => {
    const runtime = await install();
    await runtime.apply("pin", null, noop);
    const files = await fs.readdir(folder);
    expect(await runtime.apply("repair", null, noop)).toMatchObject({ pinned: true, enabled: true });
    expect(await fs.readdir(folder)).toEqual(files);
    expect(probe.mock.calls[1][0]).toBe(probe.mock.calls[0][0]);
  });

  it("retains the prior selection, cache and worker if a new generation fails its probe", async () => {
    await install();
    const exe = probe.mock.calls[0][0];
    const prior = await fs.readFile(record, "utf8");
    const files = await fs.readdir(folder);
    const worker = path.join(root, "replacement worker");
    const output = path.join(root, "replacement pack");
    await fs.mkdir(path.join(worker, "_internal"), { recursive: true });
    await fs.writeFile(path.join(worker, binary), workerBytes, { mode: 0o700 });
    await fs.writeFile(path.join(worker, "_internal", "data"), "updated data");
    const nextHost = { ...host, build: host.build + 1 };
    await packRuntime(worker, output, nextHost, expires);
    const next = readRuntimeRelease(await fs.readFile(path.join(output, "runtime-trust.json"), "utf8"),
      await fs.readFile(path.join(output, "runtime-catalog.json"), "utf8"), nextHost);
    const replacement = store(next);
    expect(await replacement.open()).toBeNull();
    probe.mockRejectedValueOnce(new Error("synthetic probe failure"));
    await expect(replacement.apply("offline", path.join(output, "local-torch.locipack"), noop)).rejects.toThrow(/probe failure/);
    expect(await fs.readFile(record, "utf8")).toBe(prior);
    expect((await fs.readdir(folder)).sort()).toEqual([...files, next.artifact.sha256 + ".locipack"].sort());
    expect(sha256(await fs.readFile(cache))).toBe(release.artifact.sha256);
    expect(await store().open()).toBe(exe);
  });

  it("drops only the corrupted cache and accepts a fresh matching pack", async () => {
    const runtime = await install();
    const damaged = await fs.readFile(cache);
    damaged[0] ^= 1;
    await fs.writeFile(cache, damaged);
    await expect(runtime.apply("repair", null, noop)).rejects.toThrow(PackError);
    expect(await runtime.info()).toMatchObject({ cached: false, installed: true });
    expect(await store().open()).toBe(probe.mock.calls[0][0]);
    await expect(runtime.apply("repair", null, noop)).rejects.toThrow(/offline pack/i);
    expect(await runtime.apply("offline", pack, noop)).toMatchObject({ cached: true, enabled: true });
  });

  it("refuses a same-length damaged input without replacing a known-good cache", async () => {
    const runtime = await install();
    const badPack = path.join(root, "damaged.locipack");
    const bytes = await fs.readFile(pack);
    bytes[bytes.length - 1] ^= 1;
    await fs.writeFile(badPack, bytes);
    await expect(runtime.apply("offline", badPack, noop)).rejects.toThrow(PackError);
    expect(sha256(await fs.readFile(cache))).toBe(release.artifact.sha256);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(await store().open()).toBe(probe.mock.calls[0][0]);
  });

  it("checks expanded content against the signed member digest before probing", async () => {
    const entry = release.entries.find(file => "sha256" in file)!;
    entry.sha256 = sha256("different content");
    const runtime = store(signed(release));
    await runtime.open();
    await expect(runtime.apply("offline", pack, noop)).rejects.toThrow(PackError);
    expect(probe).not.toHaveBeenCalled();
    expect(await fs.readdir(folder)).toEqual([path.basename(cache)]);
  });

  it("falls back to core on installed damage and repairs without re-importing", async () => {
    await install();
    const exe = probe.mock.calls[0][0];
    await fs.writeFile(exe, workerBytes.toUpperCase());
    const reopened = store();
    expect(await reopened.open()).toBeNull();
    expect(await reopened.info()).toMatchObject({ enabled: false, running: false, issue: expect.stringMatching(/repair/i) });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(await reopened.apply("repair", null, noop)).toMatchObject({ enabled: true, issue: null });
    const repaired = await store().open();
    expect(repaired).toBe(probe.mock.calls[1][0]);
    expect(repaired).not.toBe(exe);
    expect((await reopened.info()).retained).toBe(1);
    expect(await fs.readFile(exe, "utf8")).toBe(workerBytes.toUpperCase());
  });

  it.skipIf(windows)("refuses a symlink in place of an approved file even with identical bytes", async () => {
    await install();
    const exe = probe.mock.calls[0][0];
    const internal = path.join(path.dirname(exe), "_internal", "data");
    await fs.unlink(internal);
    await fs.symlink(path.join(root, "fake worker", "_internal", "data"), internal);
    expect(await store().open()).toBeNull();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("requires free space before acquiring any offline bytes", async () => {
    const runtime = store();
    await runtime.open();
    const stats = await fs.statfs(folder);
    vi.spyOn(fs, "statfs").mockResolvedValueOnce({ ...stats, bavail: 0 });
    await expect(runtime.apply("offline", pack, noop)).rejects.toThrow(/space/i);
    expect(await fs.readdir(folder)).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
  });

  it("allows a verified existing worker after expiry but blocks new installation and repair", async () => {
    await install();
    const expired = store(signed({ ...release, expires: "2000-01-01T00:00:00Z" }));
    expect(await expired.open()).toBe(probe.mock.calls[0][0]);
    await expect(expired.apply("offline", pack, noop)).rejects.toThrow(/expired/i);
    await expect(expired.apply("repair", null, noop)).rejects.toThrow(/expired/i);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("rejects rollback after an explicit upgrade even if the pack bytes are unchanged", async () => {
    await install();
    const next = store(signed({ ...release, generation: release.generation + 1, build: host.build + 1 }));
    await next.open();
    await next.apply("offline", pack, noop);
    await expect(store().open()).rejects.toThrow(PackError);
  });

  it("protects enabled, loaded and pinned slots independently and keeps cache removal separate", async () => {
    const runtime = await install();
    await expect(runtime.apply("remove", null, noop)).rejects.toThrow(/disable/i);
    const loaded = store();
    const exe = await loaded.open();
    await loaded.apply("disable", null, noop);
    await expect(loaded.apply("remove", null, noop)).rejects.toThrow(/reopen/i);
    await loaded.apply("pin", null, noop);
    const disabled = store();
    expect(await disabled.open()).toBeNull();
    await expect(disabled.apply("remove", null, noop)).rejects.toThrow(/unpin/i);
    await disabled.apply("unpin", null, noop);
    expect(await disabled.apply("remove", null, noop)).toMatchObject({ installed: false, cached: true });
    await expect(fs.stat(exe!)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await disabled.apply("clear-cache", null, noop)).toMatchObject({ cached: false });
    await expect(fs.stat(cache)).rejects.toMatchObject({ code: "ENOENT" });
    expect(sha256(await fs.readFile(pack))).toBe(release.artifact.sha256);
  });

  it.each(["enable", "repair", "remove"] as const)("honors cancellation at the last %s check", async action => {
    const runtime = await install();
    await runtime.apply("disable", null, noop);
    const prior = await fs.readFile(record, "utf8");
    await expect(runtime.apply(action, null, ({ received, total }) => {
      if (received === total && total === release.artifact.installedBytes) runtime.cancel();
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(record, "utf8")).toBe(prior);
    expect(await fs.readFile(probe.mock.calls[0][0], "utf8")).toBe(workerBytes);
  });

  it("refuses removal when the slot contains unlisted files", async () => {
    const runtime = await install();
    await runtime.apply("disable", null, noop);
    const extra = path.join(path.dirname(probe.mock.calls[0][0]), "notes.txt");
    await fs.writeFile(extra, "leave this alone");
    await expect(runtime.apply("remove", null, noop)).rejects.toThrow(PackError);
    expect(await fs.readFile(extra, "utf8")).toBe("leave this alone");
  });
});
