// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UpdateState } from "../shared/update-api";
import { UpdateService, updateTarget } from "./update-service";

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

const bytes = Buffer.from("local QA download");
const item = {
  channel: "nightly", platform: "darwin-arm64", tag: "v0.2.0-nightly.200", build: 200,
  file: "Loci-0.2.0-nightly.200-darwin-arm64.zip", bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
const feed = { schema: "loci.update-channels/v1", releases: [item] };
const fetchMock = vi.fn<typeof fetch>();
let profile: string;
const live: UpdateService[] = [];
function setup(installedBuild: number | null = 199, platform: UpdateState["platform"] = "darwin-arm64", windowsPackage = false) {
  const open = vi.fn(async (_url: string) => undefined);
  const choose = vi.fn<() => Promise<string | null>>().mockResolvedValue(null);
  const notify = vi.fn();
  const service = new UpdateService({ profile, installedBuild, installedVersion: "0.2.0", platform, windowsPackage, open, notify, choose });
  live.push(service);
  return { service, open, choose, notify };
}
beforeEach(() => {
  profile = mkdtempSync(path.join(os.tmpdir(), "loci-update-"));
  vi.stubGlobal("fetch", fetchMock.mockReset().mockImplementation(async () => Response.json(feed)));
});
afterEach(() => {
  live.splice(0).forEach(service => service.stop());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  rmSync(profile, { recursive: true, force: true });
});

describe("update checks", () => {
  it("isolates MSIX from direct downloads and opens only the Store on explicit checks", async () => {
    vi.useFakeTimers();
    writeFileSync(path.join(profile, "update-settings-v1.json"), JSON.stringify({ channel: "nightly", automatic: true }));
    const { service, open, choose } = setup(103, "win32-x64", true);
    service.start();
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    expect(service.snapshot()).toMatchObject({ status: "managed", automatic: false, release: null });
    expect(open).not.toHaveBeenCalled();
    expect(() => service.configure("preview", true)).toThrow(/Windows manages/);
    await expect(service.open(item.tag, true)).rejects.toThrow();
    await expect(service.open(item.tag, false)).rejects.toThrow();
    await expect(service.verify(item.tag)).rejects.toThrow();
    expect(choose).not.toHaveBeenCalled();
    open.mockRejectedValueOnce(new Error("private path"));
    const first = service.check();
    expect(service.check()).toBe(first);
    expect(await first).toMatchObject({ status: "managed", error: expect.stringMatching(/Couldn’t open Microsoft Store/) });
    expect(await service.check()).toMatchObject({ status: "managed", error: null, checkedAt: null, release: null });
    expect(open.mock.calls).toEqual([["ms-windows-store://downloadsandupdates"], ["ms-windows-store://downloadsandupdates"]]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(setup(103, "win32-x64").service.snapshot()).toMatchObject({ status: "idle", channel: "nightly", automatic: true });
  });

  it("starts offline on stable, keeps explicit preferences and requests only the fixed public file", async () => {
    const { service } = setup();
    service.start();
    expect(service.snapshot()).toMatchObject({ automatic: false, channel: "stable", status: "idle" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await service.check()).status).toBe("empty");
    expect(fetchMock.mock.calls[0]).toEqual([
      "https://raw.githubusercontent.com/sidd-bme/loci-app/main/desktop/update-channels.json",
      { credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", signal: expect.any(AbortSignal) },
    ]);
    expect(service.configure("nightly", false)).toMatchObject({ status: "idle", release: null, checkedAt: null });
    const resumed = setup().service;
    resumed.start();
    expect(resumed.snapshot().channel).toBe("nightly");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await resumed.check()).status).toBe("available");
  });

  it.each([[199, "available"], [200, "current"], [201, "ahead"], [null, "unknown"]] as const)(
    "compares build %s on the same compatibility version and disallows stale or older downloads", async (build, status) => {
      const { service, open, choose } = setup(build);
      service.configure("nightly", false);
      expect(await service.check()).toMatchObject({ status, release: { tag: item.tag } });
      await expect(service.open("https://other.invalid", true)).rejects.toThrow();
      await service.open(item.tag, false);
      expect(open).toHaveBeenCalledWith("https://github.com/sidd-bme/loci-app/releases/tag/" + item.tag);
      if (status === "available") {
        await service.open(item.tag, true);
        expect(open).toHaveBeenCalledWith("https://github.com/sidd-bme/loci-app/releases/download/" + item.tag + "/" + item.file);
      } else {
        await expect(service.open(item.tag, true)).rejects.toThrow();
        await expect(service.verify(item.tag)).rejects.toThrow();
      }
      service.configure("stable", false);
      await expect(service.open(item.tag, false)).rejects.toThrow();
      expect(choose).not.toHaveBeenCalled();
    });

  it("checks on opt-in, launch and daily, coalesces in-flight checks and stops on opt-out", async () => {
    vi.useFakeTimers();
    const { service } = setup();
    service.configure("nightly", true);
    await service.check();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    service.stop();
    const resumed = setup().service;
    resumed.start();
    await resumed.check();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(86_399_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(resumed.snapshot().status).toBe("available");
    resumed.configure("nightly", false);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("never applies an old response after a channel switch, even if fetch ignores abort", async () => {
    const { service } = setup();
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    service.configure("nightly", false);
    const stale = service.check();
    const signal = fetchMock.mock.calls[0][1]?.signal;
    service.configure("stable", false);
    expect(signal?.aborted).toBe(true);
    await service.check();
    pending.resolve(Response.json(feed));
    await stale;
    expect(service.snapshot()).toMatchObject({ channel: "stable", status: "empty", release: null });
  });

  it("clears stale release actions on malformed, unavailable or oversized responses", async () => {
    const { service } = setup();
    service.configure("nightly", false);
    await service.check();
    for (const response of [
      new Response("offline", { status: 503 }), new Response("not JSON"), Response.json({}),
      new Response(" ".repeat(32769) + JSON.stringify(feed)), new Response(JSON.stringify(feed), { headers: { "Content-Length": "65536" } }),
    ]) {
      fetchMock.mockResolvedValueOnce(response);
      expect(await service.check()).toMatchObject({ status: "error", release: null });
      await expect(service.open(item.tag, true)).rejects.toThrow();
    }
    fetchMock.mockRejectedValueOnce(new Error(profile));
    expect(JSON.stringify(await service.check())).not.toContain(profile);
  });

  it("malformed local preferences never imply consent and other platforms do not call GitHub", async () => {
    writeFileSync(path.join(profile, "update-settings-v1.json"), JSON.stringify({ automatic: true, channel: "other" }));
    const { service } = setup();
    service.start();
    expect(() => service.configure("preview", "yes")).toThrow();
    expect(() => service.configure("untrusted", true)).toThrow();
    expect(updateTarget("darwin", "x64")).toBe("unsupported");
    expect(updateTarget("win32", "arm64")).toBe("unsupported");
    expect(updateTarget("win32", "x64")).toBe("win32-x64");
    expect(updateTarget("darwin", "arm64")).toBe("darwin-arm64");
    const other = setup(1, updateTarget("linux", "x64")).service;
    expect((await other.check()).status).toBe("unsupported");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("binds verification to the active release and invalidates it on a second download or channel change", async () => {
    const { service, choose, notify } = setup();
    service.configure("nightly", false);
    await service.check();
    const local = path.join(profile, "chosen.zip");
    expect((await service.verify(item.tag)).verification).toBe("idle");
    writeFileSync(local, bytes);
    choose.mockResolvedValue(local);
    expect((await service.verify(item.tag)).verification).toBe("verified");
    await service.open(item.tag, true);
    expect(service.snapshot().verification).toBe("idle");
    writeFileSync(local, Buffer.alloc(bytes.length));
    expect((await service.verify(item.tag)).verification).toBe("mismatch");
    const pending = deferred<string | null>();
    choose.mockReturnValueOnce(pending.promise);
    const old = service.verify(item.tag);
    await expect(service.open(item.tag, true)).rejects.toThrow();
    service.configure("preview", false);
    pending.resolve(local);
    await old;
    expect(service.snapshot()).toMatchObject({ verification: "idle", release: null, channel: "preview" });
    expect(JSON.stringify(notify.mock.calls)).not.toContain(profile);
  });
});
