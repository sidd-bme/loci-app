// @vitest-environment node
import { EventEmitter } from "node:events";
import { type BrowserWindow, screen } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WINDOW_STATE, readWindowState, trackWindowState, WORKBENCH_MINIMUM } from "./window-state";

const profile = vi.hoisted(() => ({
  readFile: vi.fn(),
  displays: [] as { id: number; workArea: { x: number; y: number; width: number; height: number } }[],
}));
vi.mock("node:fs", () => ({ promises: { readFile: profile.readFile } }));
vi.mock("electron", async () => ({
  app: { getPath: () => "/profile" },
  screen: Object.assign(new (await import("node:events")).EventEmitter(), {
    getAllDisplays: () => profile.displays,
    getPrimaryDisplay: () => profile.displays.find(display => display.id === 1),
  }),
}));

const primary = { id: 1, workArea: { x: 0, y: 30, width: 1680, height: 1020 } };
const tablet = { id: 2, workArea: { x: -1366, y: -50, width: 1366, height: 994 } };
const onTablet = { x: -1290, y: -35, width: 1150, height: 865 };

async function restore(value: unknown) {
  profile.readFile.mockResolvedValueOnce(JSON.stringify(value));
  return readWindowState();
}

beforeEach(() => {
  profile.displays = [tablet, primary];
});

describe("restoring the workbench", () => {
  it("passes through only bounds and boolean presentation flags on a negative-origin display", async () => {
    const saved = { ...onTablet, fullscreen: true, maximized: false };
    expect(await restore({ ...saved, frame: false, alwaysOnTop: true, opacity: 0 })).toEqual(saved);
    expect(await restore({ ...onTablet, fullscreen: "false", maximized: 1 })).toEqual(onTablet);
  });

  it("keeps a fully visible span and brings a partially stranded window back after unplugging", async () => {
    const span = { x: -850, y: 45, width: 1200, height: 800 };
    expect(await restore(span)).toEqual(span);
    profile.displays = [primary];
    expect(await restore(span)).toEqual({ ...span, x: 0 });
    expect(await restore(onTablet)).toEqual({ ...onTablet, x: 0, y: 30 });
  });

  it("fits the largest overlap and falls back to the primary when the former screen is gone", async () => {
    expect(await restore({ ...onTablet, y: -400, width: 1600 })).toEqual({
      ...onTablet, x: -1366, y: -50, width: 1366,
    });
    expect(await restore({ ...onTablet, x: 3000, y: 80 })).toEqual({ ...onTablet, x: 530, y: 80 });
  });

  it("fits first launch and corrupt profiles without accepting fractions or unpaired positions", async () => {
    profile.displays = [{ id: 1, workArea: { x: 0, y: 0, width: 1200, height: 800 } }];
    const fit = { width: 1200, height: 800 };
    profile.readFile.mockRejectedValueOnce(new Error("missing file"));
    expect(await readWindowState()).toEqual(fit);
    profile.readFile.mockResolvedValueOnce("{");
    expect(await readWindowState()).toEqual(fit);
    for (const width of [WORKBENCH_MINIMUM.minWidth - 1, 1080.5, Number.MAX_SAFE_INTEGER, "1050"]) {
      expect(await restore({ ...onTablet, width, maximized: true })).toEqual(fit);
    }
    for (const x of [undefined, -0.25, Number.MAX_SAFE_INTEGER]) {
      expect(await restore({ ...onTablet, x })).toEqual({ width: onTablet.width, height: 800 });
    }
    profile.displays = [];
    expect(await restore(onTablet)).toEqual(DEFAULT_WINDOW_STATE);
  });

  it("preserves a snapped Windows rectangle when the screen and scale change", async () => {
    vi.stubGlobal("process", { ...process, platform: "win32" });
    try {
      vi.resetModules();
      const win = await import("./window-state");
      expect(win.WORKBENCH_MINIMUM).toEqual({ minWidth: 600, minHeight: 520 });
      const half = { x: 720, y: 0, width: 720, height: 852 };
      profile.displays = [{ id: 1, workArea: { ...half, x: 0, width: 1440 } }];
      profile.readFile.mockResolvedValueOnce(JSON.stringify(half));
      expect(await win.readWindowState()).toEqual(half);
      profile.displays = [{ id: 1, workArea: { x: 0, y: 0, width: 1280, height: 672 } }];
      profile.readFile.mockResolvedValueOnce(JSON.stringify(half));
      expect(await win.readWindowState()).toEqual({ x: 560, y: 0, width: 720, height: 672 });
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("prefers an eligible display and never undershoots the native minimum", async () => {
    const { minWidth, minHeight } = WORKBENCH_MINIMUM;
    const small = { id: 1, workArea: { x: 0, y: 25, width: minWidth - 74, height: minHeight - 35 } };
    profile.displays = [small, tablet];
    expect(await restore(null)).toEqual({ x: -1366, y: -3, width: 1366, height: 900 });
    expect(await restore({ ...onTablet, x: 25, y: 45 })).toEqual({ ...onTablet, x: -1150, y: 45 });
    profile.displays = [small];
    expect(await restore(onTablet)).toEqual({ x: 0, y: 25, width: minWidth, height: minHeight });
  });
});

describe("live workbench placement", () => {
  const windows: EventEmitter[] = [];
  function track(bounds = onTablet) {
    const window = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isFullScreen: vi.fn(() => false),
      isMaximized: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      getBounds: () => bounds,
      setBounds: vi.fn(),
    });
    windows.push(window);
    trackWindowState(window as unknown as BrowserWindow);
    return window;
  }

  afterEach(() => {
    for (const window of windows.splice(0)) window.emit("closed");
    for (const event of ["display-removed", "display-added", "display-metrics-changed"]) {
      expect(screen.listenerCount(event)).toBe(0);
    }
  });

  it("preserves a usable span, recovers from a changed work area and stops tracking on close", () => {
    const span = { x: -850, y: 45, width: 1200, height: 800 };
    const window = track(span);
    screen.emit("display-metrics-changed");
    expect(window.setBounds).not.toHaveBeenCalled();
    profile.displays = [{ ...tablet, workArea: { ...tablet.workArea, y: 100 } }, primary];
    screen.emit("display-metrics-changed");
    expect(window.setBounds).toHaveBeenCalledExactlyOnceWith({ ...span, x: -1200, y: 100 });
    window.emit("closed");
    screen.emit("display-removed");
    expect(window.setBounds).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["isFullScreen", "leave-full-screen"],
    ["isMaximized", "unmaximize"],
    ["isMinimized", "restore"],
  ] as const)("waits for %s to clear before moving a stranded workbench", (mode, event) => {
    const window = track();
    window[mode].mockReturnValue(true);
    profile.displays = [primary];
    screen.emit("display-removed");
    expect(window.setBounds).not.toHaveBeenCalled();
    window[mode].mockReturnValue(false);
    window.emit(event);
    window.emit(event);
    expect(window.setBounds).toHaveBeenCalledExactlyOnceWith({ ...onTablet, x: 0, y: 30 });
  });

  it("waits out a transient empty display list", () => {
    const window = track();
    profile.displays = [];
    screen.emit("display-removed");
    expect(window.setBounds).not.toHaveBeenCalled();
    profile.displays = [primary];
    screen.emit("display-added");
    expect(window.setBounds).toHaveBeenCalledExactlyOnceWith({ ...onTablet, x: 0, y: 30 });
  });

  it("can retry when the native window manager rejects the first move", () => {
    const window = track();
    profile.displays = [primary];
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      window.setBounds.mockImplementationOnce(() => { throw new Error("screen changing"); });
      screen.emit("display-removed");
      expect(log).toHaveBeenCalledTimes(1);
      window.emit("restore");
      expect(window.setBounds).toHaveBeenCalledTimes(2);
    } finally { log.mockRestore(); }
  });
});
