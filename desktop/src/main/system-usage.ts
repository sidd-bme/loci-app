import fs from "node:fs/promises";
import os from "node:os";
import type { SystemUsage, UsageCapacity } from "../shared/contracts";

function capacity(total: number, available: number): UsageCapacity | null {
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(available) ||
      available < 0 || available > total) return null;
  return { used: total - available, total };
}

function cpuTimes() {
  const cores = os.cpus();
  let busy = 0, idle = 0;
  for (const { times } of cores) {
    busy += times.user + times.nice + times.sys + times.irq;
    idle += times.idle;
  }
  return { count: cores.length, busy, idle };
}

function physicalMemory() {
  if (process.platform === "darwin" && process.getSystemMemoryInfo) {
    // Electron reports KiB. Estimate used RAM without reclaimable file caches.
    const { total, free, fileBacked, purgeable } = process.getSystemMemoryInfo();
    return capacity(total * 1024, (free + fileBacked + purgeable) * 1024);
  }
  return capacity(os.totalmem(), os.freemem());
}

/** Demand-driven. Never start a worker, run a shell or accept a renderer path. */
export function systemUsageReader(dataDirectory: string) {
  let previous: ReturnType<typeof cpuTimes> | null = null;
  let last = -Infinity;
  let cached: Promise<SystemUsage> | undefined;
  return () => {
    const now = performance.now();
    if (cached && now - last < 1000) return cached;
    const before = now - last < 15_000 ? previous : null;
    last = now;
    let cpu: number | null = null;
    try {
      previous = cpuTimes();
      if (before && before.count === previous.count) {
        const busy = previous.busy - before.busy;
        const idle = previous.idle - before.idle;
        if (busy >= 0 && idle >= 0 && busy + idle > 0) cpu = busy / (busy + idle);
      }
    } catch { previous = null; }
    let memory: UsageCapacity | null = null;
    try { memory = physicalMemory(); } catch { /* Unavailable on this sample. */ }
    cached = fs.statfs(dataDirectory)
      .then(({ blocks, bavail, bsize }) => capacity(blocks * bsize, bavail * bsize))
      .catch(() => null)
      .then(disk => ({ cpu, memory, disk }));
    return cached;
  };
}
