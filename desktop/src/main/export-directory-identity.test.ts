import { afterEach, describe, expect, it, vi } from "vitest";
import { exportDirectoryIdentity } from "./export-directory-identity";

const stat = { dev: 3201291385n, ino: 18014398509481987n };
const native = { device: "18364758545709126777", inode: String(stat.ino) };

afterEach(() => vi.unstubAllGlobals());

describe("export folder identity", () => {
  it("retains POSIX bigint identity without another worker request", async () => {
    vi.stubGlobal("process", { ...process, platform: "darwin" });
    const request = vi.fn();
    expect(await exportDirectoryIdentity({ request }, "/export", stat)).toEqual({
      device: String(stat.dev), inode: String(stat.ino),
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("binds the full Windows volume ID before exporting", async () => {
    vi.stubGlobal("process", { ...process, platform: "win32" });
    const request = vi.fn().mockResolvedValue(native);
    const folder = "C:\\data\\助手";
    expect(await exportDirectoryIdentity({ request }, folder, stat)).toEqual(native);
    expect(request).toHaveBeenCalledWith("windows_export_directory_identity", {
      directory: folder, device: String(stat.dev), inode: String(stat.ino),
    }, 0);
  });

  it.each([null, { ...native, inode: "1" }, { ...native, path: "x" },
    { ...native, device: 1 }, { ...native, device: "18446744073709551616" },
    { ...native, device: "01" }])("refuses altered or invalid answers", async (response) => {
    vi.stubGlobal("process", { ...process, platform: "win32" });
    await expect(exportDirectoryIdentity({ request: vi.fn().mockResolvedValue(response) },
      "C:\\data", stat)).rejects.toThrow("confirm");
  });
});
