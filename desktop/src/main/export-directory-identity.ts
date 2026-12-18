import type { EngineWorkerClient } from "./worker-client";

type DirectoryStat = { dev: bigint; ino: bigint };
export type ExportDirectoryIdentity = { device: string; inode: string };

// On NTFS libuv can report a DWORD volume serial while CPython reports
// the full volume ID. Pin the latter at selection, before writing anything.
// File IDs can exceed Number.MAX_SAFE_INTEGER on both platforms.
export async function exportDirectoryIdentity(
  worker: Pick<EngineWorkerClient, "request">,
  directory: string,
  stat: DirectoryStat,
): Promise<ExportDirectoryIdentity> {
  const device = String(stat.dev);
  const inode = String(stat.ino);
  if (process.platform !== "win32") return { device, inode };
  const identity = await worker.request<ExportDirectoryIdentity>(
    "windows_export_directory_identity", { directory, device, inode }, 0,
  );
  if (!identity || identity.inode !== inode || typeof identity.device !== "string" ||
      !/^(?:0|[1-9]\d{0,19})$/u.test(identity.device) || BigInt(identity.device) > 0xffffffffffffffffn ||
      Object.keys(identity).length !== 2)
    throw new Error("Could not confirm the selected export folder.");
  return { device: identity.device, inode };
}
