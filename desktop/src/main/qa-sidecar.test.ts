// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app, BrowserWindow, dialog, screen, type Display, type Rectangle } from "electron";
import { installSidecarGuard } from "./qa-sidecar";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: Object.assign(new EventEmitter(), { commandLine: { getSwitchValue: vi.fn() }, exit: vi.fn() }),
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: vi.fn(), getPrimaryDisplay: vi.fn(), getDisplayMatching: vi.fn(),
    }),
    BrowserWindow: { getAllWindows: vi.fn() },
    dialog: {},
  };
});

const primary = { id: 1, label: "Built-in", workArea: { x: 0, y: 27, width: 1680, height: 1000 } } as Display;
const tablet = { id: 42, label: "Sidecar Display (AirPlay)", workArea: { x: -1366, y: -30, width: 1366, height: 994 } } as Display;
let connected: Display[];
let windows: BrowserWindow[];

function createWindow(minimum: [number, number] = [1024, 720], visible = false) {
  let bounds = { ...primary.workArea };
  const shown: Rectangle[] = [];
  const moved: Rectangle[] = [];
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isVisible: () => visible, getMinimumSize: () => minimum,
    setFullScreenable: vi.fn(), getBounds: () => bounds,
    setBounds: (next: Partial<Rectangle>) => {
      bounds = { ...bounds, ...next };
      moved.push(bounds);
      window.emit("move");
    },
    show: () => { visible = true; shown.push(bounds); window.emit("show"); },
    showInactive: () => { visible = true; shown.push(bounds); window.emit("show"); },
    hide: () => { visible = false; },
  }) as unknown as BrowserWindow;
  windows.push(window);
  app.emit("browser-window-created", {}, window);
  return { window, shown, moved };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  connected = [primary, tablet];
  windows = [];
  vi.mocked(BrowserWindow.getAllWindows).mockImplementation(() => windows);
  vi.mocked(app.commandLine.getSwitchValue).mockReturnValue("/tmp/test-profile");
  vi.mocked(screen.getAllDisplays).mockImplementation(() => connected);
  vi.mocked(screen.getPrimaryDisplay).mockReturnValue(primary);
  vi.mocked(screen.getDisplayMatching).mockImplementation(bounds => bounds.x < 0 ? tablet : primary);
});

afterEach(() => {
  app.removeAllListeners();
  screen.removeAllListeners();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("opt-in packaged QA on a named Sidecar", () => {
  it("places the main window and each detached pane while hidden, before first show and re-show", () => {
    expect(installSidecarGuard(tablet.label, String(tablet.id))).toBe(true);
    const main = createWindow();
    expect(main.shown).toEqual([]);
    expect(main.window.getBounds()).toEqual(tablet.workArea);
    main.window.show();
    main.window.setBounds({ width: 1440, height: 960 });
    expect(main.window.getBounds()).toEqual({ ...tablet.workArea, height: 960 });
    main.window.setSize(1120, 740);
    main.window.setPosition(100, 100);
    expect(main.window.getBounds()).toMatchObject({ x: -1120, width: 1120, height: 740 });
    const child = createWindow([280, 320]);
    child.window.setBounds({ x: 1200, y: 740, width: 340, height: 460 });
    child.window.showInactive();
    child.window.hide();
    child.window.show();
    expect(child.shown).toHaveLength(2);
    for (const bounds of [...main.moved, ...child.moved, ...main.shown, ...child.shown]) {
      expect(bounds.x).toBeGreaterThanOrEqual(-1366);
      expect(bounds.y).toBeGreaterThanOrEqual(-30);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(964);
    }
    expect(Reflect.get(child.window, Symbol.for("loci.qa.sidecar"))).toBe("42");
    const preventDefault = vi.fn();
    main.window.emit("will-move", { preventDefault }, primary.workArea);
    child.window.emit("will-resize", { preventDefault }, primary.workArea);
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(app.exit).not.toHaveBeenCalled();
  });

  it.each(["missing", "primary", "renamed", "smaller", "replacement", "ambiguous"])(
    "hides all windows and blocks further shows if the display is %s", change => {
      expect(installSidecarGuard(tablet.label)).toBe(true);
      const main = createWindow();
      const second = createWindow([280, 320]);
      main.window.show();
      second.window.show();
      if (change === "missing") connected = [primary];
      if (change === "primary") vi.mocked(screen.getPrimaryDisplay).mockReturnValue(tablet);
      if (change === "renamed") connected[1] = { ...tablet, label: "Projector" };
      if (change === "smaller") connected[1] = { ...tablet, workArea: { ...tablet.workArea, height: 700 } };
      if (change === "replacement") connected[1] = { ...tablet, id: 43 };
      if (change === "ambiguous") connected.push({ ...tablet, id: 43 });
      screen.emit(change === "missing" ? "display-removed" : "display-metrics-changed");
      second.window.show();
      expect(app.exit).toHaveBeenCalledWith(1);
      expect(windows.every(window => !window.isVisible())).toBe(true);
      expect(second.shown).toHaveLength(1);
    });

  it("blocks the exact removal event even if the display list is still stale", () => {
    installSidecarGuard(tablet.label);
    const main = createWindow();
    main.window.show();
    screen.emit("display-removed", {}, tablet);
    expect(app.exit).toHaveBeenCalledWith(1);
    expect(main.window.isVisible()).toBe(false);
  });

  it("rejects a missing profile, arbitrary monitor and a changed launch ID before creating windows", () => {
    expect(installSidecarGuard(primary.label)).toBe(false);
    expect(installSidecarGuard(tablet.label, "43")).toBe(false);
    vi.mocked(app.commandLine.getSwitchValue).mockReturnValue("");
    expect(installSidecarGuard(tablet.label)).toBe(false);
    expect(app.listenerCount("browser-window-created")).toBe(0);
    expect(app.exit).toHaveBeenCalledTimes(3);
  });

  it("does not show if the screen changes between creation and ready-to-show", () => {
    installSidecarGuard(tablet.label);
    const main = createWindow();
    connected = [primary];
    main.window.show();
    expect(main.shown).toEqual([]);
    expect(app.exit).toHaveBeenCalledWith(1);
  });

  it.each(["live minimum", "requested exact size", "wrong display", "already visible"])(
    "blocks a window on an invalid %s", problem => {
      installSidecarGuard(tablet.label);
      if (problem === "wrong display") vi.mocked(screen.getDisplayMatching).mockReturnValue(primary);
      const main = createWindow(problem === "live minimum" ? [1500, 720] : undefined, problem === "already visible");
      if (problem === "requested exact size") main.window.setSize(1500, 740);
      main.window.show();
      expect(main.shown).toEqual([]);
      expect(main.window.isVisible()).toBe(false);
      expect(app.exit).toHaveBeenCalledWith(1);
    });

  it("blocks unplanned native pickers and permits a fixture-specific simulation", async () => {
    installSidecarGuard(tablet.label);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ["fixture"] });
    expect(await dialog.showOpenDialog({})).toMatchObject({ filePaths: ["fixture"] });
    expect(app.exit).not.toHaveBeenCalled();
    expect(() => dialog.showSaveDialog({})).toThrow(/blocked/);
    expect(app.exit).toHaveBeenCalledWith(1);
  });
});
