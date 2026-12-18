// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import type { StatsFs } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { systemUsageReader } from "./system-usage";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const cpu = (busy: number, idle: number) => ({
  model: "test", speed: 1000, times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
});

it("accounts for reclaimable Mac memory in KiB and uses Windows available RAM directly", async () => {
  const getSystemMemoryInfo = vi.fn(() => ({ total: 8192, free: 128, fileBacked: 1792, purgeable: 128 }));
  const host = Object.create(process, {
    platform: { value: "darwin", writable: true },
    getSystemMemoryInfo: { value: getSystemMemoryInfo },
  });
  vi.spyOn(fs, "statfs").mockRejectedValue(new Error("Offline"));
  vi.spyOn(os, "totalmem").mockReturnValue(8192 * 1024);
  vi.spyOn(os, "freemem").mockReturnValue(3072 * 1024);
  vi.stubGlobal("process", host);
  expect((await systemUsageReader("data")()).memory).toEqual({ used: 6144 * 1024, total: 8192 * 1024 });
  host.platform = "win32";
  expect((await systemUsageReader("data")()).memory).toEqual({ used: 5120 * 1024, total: 8192 * 1024 });
  expect(getSystemMemoryInfo).toHaveBeenCalledTimes(1);
});

it("measures intervals across cores, reports the local data volume and coalesces fast requests", async () => {
  vi.useFakeTimers();
  const cpus = vi.spyOn(os, "cpus").mockReturnValueOnce([cpu(100, 0), cpu(100, 0)])
    .mockReturnValue([cpu(150, 50), cpu(100, 100)]);
  vi.spyOn(os, "totalmem").mockReturnValue(800);
  vi.spyOn(os, "freemem").mockReturnValue(140);
  const disk = vi.spyOn(fs, "statfs").mockResolvedValue({
    blocks: 100, bsize: 1024, bfree: 60, bavail: 50,
  } as StatsFs);
  const reader = systemUsageReader("/private/example");
  const first = await reader();
  expect(first).toEqual({ cpu: null, memory: { used: 660, total: 800 }, disk: { used: 51200, total: 102400 } });
  expect(disk).toHaveBeenCalledWith("/private/example");
  expect(await reader()).toBe(first);
  expect(cpus).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2000);
  expect((await reader()).cpu).toBe(0.25);
  vi.advanceTimersByTime(2000);
  expect((await reader()).cpu).toBeNull(); // no elapsed ticks
  cpus.mockReturnValue([cpu(200, 100)]);
  vi.advanceTimersByTime(2000);
  expect((await reader()).cpu).toBeNull(); // different topology
  cpus.mockReturnValue([cpu(250, 140)]);
  vi.advanceTimersByTime(15000);
  expect((await reader()).cpu).toBeNull(); // resumed after suspension
});

it("isolates unavailable metrics and never sends OS errors or paths", async () => {
  vi.useFakeTimers();
  vi.spyOn(os, "cpus").mockReturnValueOnce([cpu(10, 10)]).mockReturnValueOnce([cpu(10, 20)])
    .mockReturnValueOnce([cpu(20, 20)]).mockReturnValueOnce([cpu(0, 0)]);
  vi.spyOn(os, "totalmem").mockReturnValue(10);
  vi.spyOn(os, "freemem").mockReturnValueOnce(11).mockReturnValue(0);
  vi.spyOn(fs, "statfs").mockRejectedValueOnce(new Error("Offline /private/example"))
    .mockResolvedValue({ blocks: 2 ** 54, bsize: 4096, bavail: 3 } as StatsFs);
  const read = systemUsageReader("/private/example");
  expect(await read()).toEqual({ cpu: null, disk: null, memory: null });
  vi.advanceTimersByTime(1000);
  expect(await read()).toEqual({ cpu: 0, disk: null, memory: { used: 10, total: 10 } });
  vi.advanceTimersByTime(1000);
  expect((await read()).cpu).toBe(1);
  vi.advanceTimersByTime(1000);
  expect((await read()).cpu).toBeNull();
});
