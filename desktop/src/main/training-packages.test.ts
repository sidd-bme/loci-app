// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { TrainingPackages } from "./training-packages";

const picker = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }));
vi.mock("electron", () => ({ dialog: picker }));
const sha256 = "a".repeat(64);
const path = "/private/location/model.locicells";
const project = "Study";
const model = { origin: "import", package_sha256: sha256 };
const weights_sha256 = "b".repeat(64);
const confirm = { rights: { private_training: true }, confirm: true, sha256 };
const chosen = { sha256, bytes: 700000, card: { name: "Example" }, path };

function setup() {
  const gate = new TrainingPackages();
  const request = vi.fn();
  const take = (operation: string, data: object, epoch = 1) =>
    gate.transfer({ request }, project, epoch, () => true, "training_package_" + operation,
      data as Record<string, unknown>);
  return { request, gate, take, async choose() {
    picker.showOpenDialog.mockResolvedValueOnce({ filePaths: [path] });
    request.mockResolvedValueOnce(chosen);
    return await take("choose", {}) as { token: string };
  } };
}
describe("training package picker", () => {
  it("holds the path in main and consumes a choice once", async () => {
    const { choose, take, request } = setup();
    const result = await choose();
    expect(result).not.toHaveProperty("path");
    const payload = { ...confirm, token: result.token };
    request.mockResolvedValueOnce({ model, path });
    await expect(take("import", payload)).resolves.toEqual({ model });
    expect(request).toHaveBeenLastCalledWith("research_training_import", { project, path, ...confirm }, 0);
    await expect(take("import", payload)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("rejects forged paths, stale studies, substitution and expired approvals", async () => {
    const { choose, take, request } = setup();
    for (const change of [{ path }, { sha256: weights_sha256 }, { token: "bad" }, { confirm: 1 }]) {
      await expect(take("import", { ...confirm, token: (await choose()).token, ...change })).rejects.toThrow();
    }
    await expect(take("import", { ...confirm, token: (await choose()).token }, 2)).rejects.toThrow();
    try {
      vi.useFakeTimers();
      const { token } = await choose();
      vi.advanceTimersByTime(900001);
      await expect(take("import", { ...confirm, token })).rejects.toThrow();
    } finally { vi.useRealTimers(); }
    expect(request.mock.calls.every(([op]) => op === "research_training_inspect")).toBe(true);
  });
  it("bounds export to the selected digest and honours cancelled pickers", async () => {
    const { take, request } = setup();
    const info = { model_id: "c".repeat(32), weights_sha256, confirm: true };
    picker.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    await expect(take("export", info)).resolves.toBeNull();
    await expect(take("export", { ...info, path })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    picker.showSaveDialog.mockResolvedValueOnce({ filePath: path });
    request.mockResolvedValueOnce({ weights_sha256, sha256, path });
    await expect(take("export", info)).resolves.toEqual({ sha256, weights_sha256 });
    expect(request).toHaveBeenLastCalledWith("research_training_export", { ...info, project, path }, 0);
  });
});
