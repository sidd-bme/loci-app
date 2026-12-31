import { type BrowserWindow, type Display, app, screen } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { recoverDisplayBounds } from "./image-window-layout";

export interface PersistedWindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
  fullscreen?: boolean;
}

export const DEFAULT_WINDOW_STATE: PersistedWindowState = {
  width: 1440,
  height: 900,
};

// Mac Split View and Windows Snap leave a divider or window frame around
// each half. The renderer keeps a single panel alongside the image there.
export const WORKBENCH_MINIMUM = process.platform === "win32"
  ? { minWidth: 600, minHeight: 520 }
  : process.platform === "darwin"
    ? { minWidth: 620, minHeight: 600 }
    : { minWidth: 1024, minHeight: 720 };
const statePath = () => path.join(app.getPath("userData"), "window-state.json");

function workAreas({ minWidth, minHeight } = WORKBENCH_MINIMUM) {
  const displays = screen.getAllDisplays();
  if (!displays.length) return [];
  const primary = screen.getPrimaryDisplay().id;
  const areas = [...displays]
    .sort((a, b) => Number(b.id === primary) - Number(a.id === primary))
    .map(({ workArea }) => workArea);
  if (areas.some(area => area.width >= minWidth && area.height >= minHeight)) return areas;
  // On a small display preserve the native minimum and keep the title bar reachable.
  return areas.map(area => ({
    ...area, width: Math.max(area.width, minWidth), height: Math.max(area.height, minHeight),
  }));
}

// Keep both the origin and the opposite edge within native signed integer range.
function isDip(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) < 2 ** 30;
}

function restoreWindowState(value: unknown): PersistedWindowState {
  const areas = workAreas();
  if (!areas.length) return DEFAULT_WINDOW_STATE;
  const { minWidth, minHeight } = WORKBENCH_MINIMUM;
  const { width, height, x, y, maximized, fullscreen } = (value ?? {}) as Partial<PersistedWindowState>;
  const valid = isDip(width) && width >= minWidth && isDip(height) && height >= minHeight;
  const size = valid ? { width, height } : DEFAULT_WINDOW_STATE;
  // The caller passes these properties directly to BrowserWindow. Never pass
  // through additional options from the profile, even on a valid rectangle.
  const flags = {
    ...(valid && typeof maximized === "boolean" && { maximized }),
    ...(valid && typeof fullscreen === "boolean" && { fullscreen }),
  };
  if (valid && isDip(x) && isDip(y)) {
    return { ...recoverDisplayBounds({ x, y, width, height }, areas, WORKBENCH_MINIMUM), ...flags };
  }
  // Let the window manager center a first launch unless the primary cannot fit.
  const area = areas.find(a => a.width >= minWidth && a.height >= minHeight) ?? areas[0];
  const fit = {
    width: Math.min(size.width, area.width),
    height: Math.min(size.height, area.height),
    ...flags,
  };
  if (area === areas[0]) return fit;
  return {
    ...fit,
    x: area.x + Math.floor((area.width - fit.width) / 2),
    y: area.y + Math.floor((area.height - fit.height) / 2),
  };
}

export async function readWindowState(): Promise<PersistedWindowState> {
  let value: unknown;
  try {
    value = JSON.parse(await fs.readFile(statePath(), "utf8"));
  } catch {
    // A missing or damaged local profile uses the same first-launch fit.
  }
  return restoreWindowState(value);
}

async function writeWindowState(state: PersistedWindowState): Promise<void> {
  const destination = statePath();
  const temporary = `${destination}.tmp`;
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(temporary, JSON.stringify(state), "utf8");
  await fs.rename(temporary, destination);
}

/** Keep a live window reachable without persisting its bounds or changing focus. */
export function keepWindowOnScreen(window: BrowserWindow, minimum: typeof WORKBENCH_MINIMUM): void {
  let recoveryPending = false;
  let removedArea: Display["workArea"] | undefined;
  const recover = () => {
    if (!recoveryPending || window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    const before = window.getBounds();
    // macOS also reports a normal presentation sized to the entire Sidecar
    // work area as maximized. It may never send an unmaximize event.
    if (window.isMaximized() && !(removedArea && before.x === removedArea.x && before.y === removedArea.y &&
        before.width === removedArea.width && before.height === removedArea.height)) return;
    const areas = workAreas(minimum);
    if (!areas.length) return;
    recoveryPending = false;
    removedArea = undefined;
    const next = recoverDisplayBounds(before, areas, minimum);
    if (next !== before) {
      try { window.setBounds(next); }
      catch {
        recoveryPending = true;
        console.error("Could not reposition the Loci window after the display change.");
      }
    }
  };
  const onDisplayRemoved = (_event: unknown, removed: Display) => {
    removedArea = removed?.workArea;
    onDisplayChange();
  };
  const onDisplayChange = () => {
    recoveryPending = true;
    recover();
  };
  screen.on("display-removed", onDisplayRemoved);
  screen.on("display-metrics-changed", onDisplayChange);
  screen.on("display-added", recover);
  window.on("restore", recover);
  window.on("unmaximize", recover);
  window.on("leave-full-screen", recover);
  window.once("closed", () => {
    screen.removeListener("display-removed", onDisplayRemoved);
    screen.removeListener("display-metrics-changed", onDisplayChange);
    screen.removeListener("display-added", recover);
  });
}

export function trackWindowState(window: BrowserWindow): void {
  keepWindowOnScreen(window, WORKBENCH_MINIMUM);
  let timer: NodeJS.Timeout | undefined;
  const persist = () => {
    if (window.isDestroyed()) return;
    const bounds = window.isMaximized() || window.isFullScreen() ? window.getNormalBounds() : window.getBounds();
    void writeWindowState({
      ...bounds,
      maximized: window.isMaximized(),
      fullscreen: window.isFullScreen(),
    }).catch((error) => console.error("Could not save Loci window state", error));
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(persist, 250);
  };

  window.on("resize", schedule);
  window.on("move", schedule);
  window.on("maximize", schedule);
  window.on("unmaximize", schedule);
  window.on("enter-full-screen", schedule);
  window.on("leave-full-screen", schedule);
  window.on("close", persist);
  window.once("closed", () => {
    if (timer) clearTimeout(timer);
  });
}
