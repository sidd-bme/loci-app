import { createHash } from "node:crypto";
import { constants, promises as fs, type BigIntStats } from "node:fs";
import path from "node:path";
import type { UpdateRelease } from "../shared/update-api";

function unchanged(first: BigIntStats, other: BigIntStats): boolean {
  return other.isFile() && first.dev === other.dev && first.ino === other.ino &&
    first.size === other.size && first.ctimeNs === other.ctimeNs && first.mtimeNs === other.mtimeNs;
}

/** Verify the bytes selected in the native picker, independently of a browser's filename suffix. */
export async function verifyUpdateFile(file: string, release: UpdateRelease, signal: AbortSignal): Promise<boolean> {
  const { bytes, sha256 } = release;
  if (signal.aborted || !path.isAbsolute(file) || !Number.isSafeInteger(bytes) || bytes < 1 ||
      !/^[a-f0-9]{64}$/.test(sha256)) return false;

  try {
    const initial = await fs.lstat(file, { bigint: true });
    if (signal.aborted || !initial.isFile() || initial.size !== BigInt(bytes)) return false;
    // The path can change between lstat and open. Do not follow a replacement link
    // or block the worker pool if a FIFO takes the place of the download.
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!unchanged(initial, await handle.stat({ bigint: true }))) return false;
      const hash = createHash("sha256");
      const block = Buffer.allocUnsafe(Math.min(bytes, 256 * 1024));
      let offset = 0;
      while (offset < bytes) {
        if (signal.aborted) return false;
        const { bytesRead } = await handle.read(block, 0, Math.min(block.length, bytes - offset), offset);
        if (!bytesRead) return false;
        hash.update(block.subarray(0, bytesRead));
        offset += bytesRead;
      }
      if (signal.aborted || hash.digest("hex") !== sha256 ||
          !unchanged(initial, await handle.stat({ bigint: true }))) return false;
    } finally {
      await handle.close();
    }
    // Check the selected name as well as the open descriptor after the last read.
    return unchanged(initial, await fs.lstat(file, { bigint: true })) && !signal.aborted;
  } catch {
    if (signal.aborted) return false;
    throw new Error("Could not read the selected download.");
  }
}
