import { EventEmitter } from "node:events";
import path from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import type { CytometryDocument } from "../shared/cytometry";
import { initial, sample } from "../shared/cytometry-fixture";
import { CytometryWindow } from "./cytometry-window";

const { handlers, pick, save, confirm } = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
  pick: vi.fn(), save: vi.fn(), confirm: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: never) => handlers.set(channel, handler) },
  dialog: { showOpenDialog: pick, showSaveDialog: save, showMessageBoxSync: confirm },
}));

class WindowStub extends EventEmitter {
  destroyed = false;
  webContents = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => this.destroyed });
  show = vi.fn();
  focus = vi.fn();
  isMinimized = vi.fn(() => false);
  restore = vi.fn();
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit("closed"); }
  async call(name: string, ...args: unknown[]) {
    return handlers.get("loci-cytometry:" + name)!({
      sender: this.webContents, senderFrame: this.webContents.mainFrame,
    } as unknown as IpcMainInvokeEvent, ...args);
  }
}
const file = (name: string) => path.resolve("private", name);
const first = file("first.fcs"), second = file("second.FCS"), strategy = file("saved.json");
const digest = "e".repeat(64), other = "d".repeat(64);
const next = { ...initial, bins: 32 };
const reply = (id = "a", request = initial) => ({
  ...sample(id, request), debug: first, result_sha256: id === "a" ? digest : other,
});

let manager: CytometryWindow;
async function setup() {
  const owner = new WindowStub(), child = new WindowStub();
  const create = vi.fn(() => ({ window: child as unknown as BrowserWindow, load: async () => {} }));
  const worker = { request: vi.fn(), cancelCurrent: vi.fn(() => true), dispose: vi.fn(), forceDispose: vi.fn() };
  manager = new CytometryWindow(create, worker);
  manager.registerMain(owner as unknown as BrowserWindow);
  manager.registerIpc();
  await owner.call("open");
  const choose = async (...filePaths: string[]) => {
    pick.mockResolvedValueOnce({ canceled: false, filePaths });
    return await child.call("choose") as CytometryDocument[];
  };
  return { owner, child, worker, create, choose };
}

afterEach(async () => {
  await manager?.dispose();
  handlers.clear(); pick.mockReset(); save.mockReset(); confirm.mockReset();
});

it("reuses one window, rejects foreign frames, and accepts no renderer path grants", async () => {
  const { owner, child, create, worker } = await setup();
  child.isMinimized.mockReturnValue(true);
  manager.menu();
  await owner.call("open");
  expect(create).toHaveBeenCalledOnce();
  expect(child.restore).toHaveBeenCalledTimes(2);
  await expect(child.call("open")).rejects.toThrow();
  await expect(owner.call("open", first)).rejects.toThrow();
  await expect(owner.call("choose")).rejects.toThrow();
  await expect(new WindowStub().call("choose")).rejects.toThrow();
  await expect(handlers.get("loci-cytometry:choose")!({ sender: child.webContents, senderFrame: {} } as never)).rejects.toThrow();
  await expect(child.call("choose", first)).rejects.toThrow();
  await expect(child.call("analyze", first, initial)).rejects.toThrow();
  await expect(child.call("strategy", first)).rejects.toThrow();
  await expect(child.call("export", [first], initial, "csv", first)).rejects.toThrow();
  expect(pick).not.toHaveBeenCalled();
  expect(worker.request).not.toHaveBeenCalled();
  manager.suspend();
  await expect(child.call("choose")).rejects.toThrow();
  manager.resume();
  owner.webContents.emit("did-start-navigation", { isMainFrame: false });
  expect(child.destroyed).toBe(false);
  owner.webContents.emit("did-start-navigation", { isMainFrame: true });
  expect(child.destroyed).toBe(true);
});

it("keeps paths private, checks panel, token, digest and request, and requires a matching receipt", async () => {
  const { worker: { request }, child, choose } = await setup();
  request.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply("b"));
  const [a, b] = await choose(first, second);
  expect(a.name).toBe("first.fcs");
  expect(a.token).not.toBe("a");
  expect(JSON.stringify(a)).not.toMatch(/private|debug|result_sha256/);
  expect(request).toHaveBeenNthCalledWith(1, "research_cytometry_inspect", { path: first });
  for (const bad of [{ ...next, path: first }, { ...next, panel_sha256: other }])
    await expect(child.call("analyze", a.token, bad)).rejects.toThrow();
  request.mockResolvedValueOnce(reply("b", next)).mockResolvedValueOnce(reply())
    .mockResolvedValueOnce(reply("a", next));
  await expect(child.call("analyze", a.token, next)).rejects.toThrow();
  await expect(child.call("analyze", a.token, next)).rejects.toThrow();
  expect(await child.call("analyze", a.token, next)).toMatchObject({ token: a.token, name: a.name, request: next });
  expect(request).toHaveBeenLastCalledWith("research_cytometry_analyze", { path: first, sha256: a.sha256, request: next });
  const tokens = [a.token, b.token];
  for (const bad of [[], [a.token, a.token], [b.token], [first], Array.from({ length: 33 }, (_, i) => String(i))])
    await expect(child.call("export", bad, next, "json")).rejects.toThrow();
  await expect(child.call("export", tokens, initial, "py")).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(reply("b", next));
  pick.mockResolvedValueOnce({ canceled: false, filePaths: [strategy] });
  const replayed = await child.call("strategy", b.token);
  expect(replayed).toMatchObject({ token: b.token, name: b.name, request: next });
  expect(request).toHaveBeenLastCalledWith("research_cytometry_strategy", { path: second, sha256: b.sha256, strategy });
  save.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ canceled: false, filePath: file("bad.csv") })
    .mockResolvedValue({ canceled: false, filePath: strategy });
  expect(await child.call("export", tokens, next, "json")).toBe(false);
  await expect(child.call("export", tokens, next, "json")).rejects.toThrow();
  const receipt = { sha256: "c".repeat(64), byte_length: 998, format: "json", results: [digest, other] };
  request.mockResolvedValueOnce({ ...receipt, results: [other, digest] }).mockResolvedValueOnce(receipt);
  await expect(child.call("export", tokens, next, "json")).rejects.toThrow("verify");
  expect(await child.call("export", tokens, next, "json")).toBe(true);
  expect(request).toHaveBeenLastCalledWith("research_cytometry_export", {
    format: "json", destination: strategy, request: next, samples: [
      { path: first, sha256: a.sha256, result_sha256: digest },
      { path: second, sha256: b.sha256, result_sha256: other },
    ],
  });
  save.mockResolvedValueOnce({ canceled: true });
  expect(await child.call("export", [b.token], initial, "csv")).toBe(false);
});

it("grants all or none, denies arbitrary extensions, and enforces both file caps before worker reads", async () => {
  const { worker: { request }, choose, child } = await setup();
  pick.mockResolvedValueOnce({ canceled: true });
  expect(await child.call("choose")).toEqual([]);
  for (const files of [[first, "relative.fcs"], [file("plugin.py")], [file("bad\nname.fcs")], Array(33).fill(first)])
    await expect(choose(...files)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(reply()).mockRejectedValueOnce(new Error("Cannot read " + second));
  await expect(choose(first, second)).rejects.not.toThrow("private");
  let i = 0;
  request.mockImplementation(async () => ({ ...reply(), sha256: (++i).toString(16).padStart(64, "a") }));
  const paths = Array.from({ length: 128 }, (_, j) => file(j + ".fcs"));
  const opened = [];
  for (let j = 0; j < 128; j += 32) opened.push(...await choose(...paths.slice(j, j + 32)));
  await expect(choose(first)).rejects.toThrow("128");
  await expect(child.call("export", opened.map(d => d.token), initial, "csv")).rejects.toThrow();
  expect(i).toBe(128);
});

it("revokes pending pickers on navigation, rejects stale tokens and protects writes and drafts", async () => {
  const { worker, child, choose } = await setup();
  worker.request.mockResolvedValueOnce(reply());
  const [a] = await choose(first);
  await child.call("dirty", true);
  confirm.mockReturnValueOnce(0);
  expect(manager.confirmLeave()).toBe(false);
  await child.call("dirty", false);
  expect(manager.confirmLeave()).toBe(true);
  let finish!: (result: unknown) => void;
  save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = child.call("export", [a.token], initial, "csv");
  expect(manager.confirmLeave()).toBe(false);
  await child.call("cancel");
  expect(worker.cancelCurrent).not.toHaveBeenCalled();
  await expect(child.call("choose")).rejects.toThrow();
  child.webContents.emit("render-process-gone");
  finish({ canceled: false, filePath: file("stale.csv") });
  await expect(pending).rejects.toThrow();
  expect(worker.request).toHaveBeenCalledOnce();
  await expect(child.call("analyze", a.token, next)).rejects.toThrow();
});
