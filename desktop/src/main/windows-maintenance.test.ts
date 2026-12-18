import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { isolateWindowsMaintenance } from "./windows-maintenance";

let root: string;
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function startup() {
  root = mkdtempSync(path.join(tmpdir(), "maintenance test "));
  const quit = vi.fn();
  const setPath = vi.fn();
  const getPath = vi.fn((name: string) => {
    if (name !== "temp") throw new Error("Unexpected access to an existing profile");
    return root;
  });
  isolateWindowsMaintenance({ getPath, setPath, once: quit });
  const dir = setPath.mock.calls[0][1] as string;
  expect(path.dirname(dir)).toBe(root);
  expect(setPath.mock.calls).toEqual([["userData", dir], ["sessionData", dir]]);
  expect(quit.mock.calls[0][0]).toBe("quit");
  return { dir, cleanup: quit.mock.calls[0][1] as () => void };
}

it("keeps installer caches in a temporary profile and cleans only that profile on exit", () => {
  const { dir, cleanup } = startup();
  writeFileSync(path.join(dir, "Local State"), "synthetic cache");
  writeFileSync(path.join(root, "keep"), "preserve");
  cleanup();
  expect(existsSync(dir)).toBe(false);
  expect(readFileSync(path.join(root, "keep"), "utf8")).toBe("preserve");
});

it("leaves a substituted directory untouched", () => {
  const { dir, cleanup } = startup();
  renameSync(dir, dir + "-moved");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "keep"), "other");
  cleanup();
  expect(readFileSync(path.join(dir, "keep"), "utf8")).toBe("other");
});
