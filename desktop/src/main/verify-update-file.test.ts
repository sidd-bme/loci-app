// @vitest-environment node
import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UpdateRelease } from "../shared/update-api";
import { verifyUpdateFile } from "./verify-update-file";

const contents = Buffer.alloc(256 * 1024 + 19, 0x4c);
const release: UpdateRelease = {
  tag: "v1.0.0", build: 110, file: "Loci-1.0.0-darwin-arm64.zip",
  bytes: contents.length, sha256: createHash("sha256").update(contents).digest("hex"),
};
let root: string, file: string, controller: AbortController;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loci-update-")));
  file = path.join(root, "Loci-1.0.0-darwin-arm64 (1).zip");
  await fs.writeFile(file, contents);
  controller = new AbortController();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

// Interleave changes deterministically with a real read on the real file descriptor.
function afterFirstRead(change: () => void | Promise<void>) {
  const open = fs.open;
  const trace = { bytesRead: 0, closed: false };
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    const handle = await open(...args);
    const read = handle.read.bind(handle);
    const close = handle.close.bind(handle);
    vi.spyOn(handle, "close").mockImplementationOnce(async () => {
      await close();
      trace.closed = true;
    });
    vi.spyOn(handle, "read").mockImplementationOnce(async (...args) => {
      const result = await read(...args);
      trace.bytesRead = result.bytesRead;
      await change();
      return result;
    });
    return handle;
  });
  return trace;
}

it("accepts a browser-renamed copy using bounded reads and leaves the download intact", async () => {
  const trace = afterFirstRead(() => {});
  expect(await verifyUpdateFile(file, release, controller.signal)).toBe(true);
  expect(trace.bytesRead).toBeGreaterThan(0);
  expect(trace.bytesRead).toBeLessThan(contents.length);
  expect(trace.closed).toBe(true);
  expect(await fs.readdir(root)).toEqual([path.basename(file)]);
  expect((await fs.readFile(file)).equals(contents)).toBe(true);
});

it("rejects a size mismatch or cancelled request before opening the path", async () => {
  const open = vi.spyOn(fs, "open");
  expect(await verifyUpdateFile(file, { ...release, bytes: contents.length - 1 }, controller.signal)).toBe(false);
  controller.abort();
  expect(await verifyUpdateFile(file, release, controller.signal)).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

it("rejects a same-length file with a different digest", async () => {
  expect(await verifyUpdateFile(file, { ...release, sha256: "0".repeat(64) }, controller.signal)).toBe(false);
});

it("refuses a directory and does not open it", async () => {
  const open = vi.spyOn(fs, "open");
  expect(await verifyUpdateFile(root, release, controller.signal)).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

it.skipIf(process.platform === "win32")("rejects links and requests nonblocking, no-follow reads", async () => {
  const link = path.join(root, "linked.zip");
  await fs.symlink(file, link);
  const open = vi.spyOn(fs, "open");
  expect(await verifyUpdateFile(link, release, controller.signal)).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(await verifyUpdateFile(file, release, controller.signal)).toBe(true);
  expect(open).toHaveBeenCalledWith(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
});

it.each(["abort", "truncate", "grow", "rewrite", "replace"])("fails closed and releases the handle on %s", async (action) => {
  const trace = afterFirstRead(async () => {
    if (action === "abort") controller.abort();
    if (action === "truncate") await fs.truncate(file, 0);
    if (action === "grow") await fs.appendFile(file, "x");
    if (action === "rewrite") {
      // Modify only already-hashed bytes and force an observable metadata change.
      const handle = await fs.open(file, "r+");
      try { await handle.write(Buffer.from("x"), 0, 1, 0); }
      finally { await handle.close(); }
      await fs.utimes(file, 1, 1);
    }
    if (action === "replace") {
      await fs.rename(file, path.join(root, "old.zip"));
      await fs.writeFile(file, contents);
    }
  });
  expect(await verifyUpdateFile(file, release, controller.signal)).toBe(false);
  expect(trace.bytesRead).toBeGreaterThan(0);
  expect(trace.closed).toBe(true);
});

it("closes on read failure and exposes no local path or original error", async () => {
  const trace = afterFirstRead(() => { throw new Error("private path: " + file); });
  await expect(verifyUpdateFile(file, release, controller.signal)).rejects.toThrow(/^Could not read the selected download\.$/);
  expect(trace.closed).toBe(true);
});
