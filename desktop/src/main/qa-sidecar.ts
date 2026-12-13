import { app, BrowserWindow, dialog, screen, type Rectangle } from "electron";
import { WORKBENCH_MINIMUM } from "./window-state";

function contains(area: Rectangle, bounds: Rectangle) {
  return bounds.x >= area.x && bounds.y >= area.y &&
    bounds.x + bounds.width <= area.x + area.width &&
    bounds.y + bounds.height <= area.y + area.height;
}

// A Playwright launch can resolve *after* ready-to-show. Install before the first
// hidden BrowserWindow instead. Never apply this policy to ordinary profiles.
export function installSidecarGuard(name: string, expectedId?: string): boolean {
  let blocked = false;
  const block = (reason: string) => {
    if (!blocked) {
      blocked = true;
      for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.hide();
      console.error(JSON.stringify({ qa: "secondary-display", event: "blocked", reason }));
      app.exit(1);
    }
    return false;
  };
  if (!app.commandLine.getSwitchValue("user-data-dir") || !/sidecar|ipad/iu.test(name)) {
    return block("Expected a separate QA profile and an exact Sidecar or iPad display name.");
  }

  let pinned = expectedId;
  const target = () => {
    if (blocked) return;
    const matches = screen.getAllDisplays().filter(display => display.label === name);
    const display = matches[0];
    if (matches.length !== 1 || display.id === screen.getPrimaryDisplay().id ||
        (pinned !== undefined && String(display.id) !== pinned) ||
        display.workArea.width < WORKBENCH_MINIMUM.minWidth ||
        display.workArea.height < WORKBENCH_MINIMUM.minHeight) {
      block("The named Sidecar is unavailable, ambiguous, replaced, primary or too small.");
      return;
    }
    pinned = String(display.id);
    return display;
  };
  if (!target()) return false;

  function verify(window: BrowserWindow): boolean {
    const display = target();
    if (!display || window.isDestroyed()) return false;
    const bounds = window.getBounds();
    const [width, height] = window.getMinimumSize();
    return (contains(display.workArea, bounds) && bounds.width >= width && bounds.height >= height &&
      screen.getDisplayMatching(bounds).id === display.id) || block("A QA window escaped the Sidecar work area.");
  }

  function guard(window: BrowserWindow) {
    const setBounds = window.setBounds.bind(window);
    const show = window.show.bind(window);
    const showInactive = window.showInactive.bind(window);
    let fitting = false;
    function place(change: Partial<Rectangle> = {}, exact = false) {
      const area = target()?.workArea;
      if (!area || window.isDestroyed()) return false;
      const bounds = { ...window.getBounds(), ...change };
      const [minWidth, minHeight] = window.getMinimumSize();
      // A preferred layout (including a saved larger desktop) can fit the
      // tablet. An explicit setSize test must really exercise its named size.
      const width = Math.max(minWidth, Math.min(area.width, bounds.width));
      const height = Math.max(minHeight, Math.min(area.height, bounds.height));
      if (width > area.width || height > area.height ||
          (exact && (width !== bounds.width || height !== bounds.height))) {
        return block("The requested QA window size does not fit Sidecar.");
      }
      const x = Math.min(Math.max(bounds.x, area.x), area.x + area.width - width);
      const y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - height);
      fitting = true;
      try {
        setBounds({ x, y, width, height }, false);
      } finally {
        fitting = false;
      }
      if (!verify(window)) return false;
      const actual = window.getBounds();
      return !exact || (width === actual.width && height === actual.height) ||
        block("The OS did not apply the requested QA window size.");
    }

    // Cover detached panes, saved layouts, re-focus and renderer reloads. No
    // animated move through the primary display, even for a scripted resize.
    window.setBounds = bounds => { place(bounds); };
    window.setSize = (width, height) => { place({ width, height }, true); };
    window.setPosition = (x, y) => { place({ x, y }); };
    window.show = () => { if (place()) show(); };
    window.showInactive = () => { if (place()) showInactive(); };
    if (window.isVisible()) return block("A QA window was created visible.");
    window.setFullScreenable(false);
    window.on("will-move", (event, bounds) => {
      const area = target()?.workArea;
      if (!area || !contains(area, bounds)) event.preventDefault();
    });
    window.on("will-resize", (event, bounds) => {
      const area = target()?.workArea;
      if (!area || !contains(area, bounds)) event.preventDefault();
    });
    const check = () => { if (!fitting) verify(window); };
    window.on("move", check);
    window.on("resize", check);
    window.on("show", check);
    if (place()) Object.defineProperty(window, Symbol.for("loci.qa.sidecar"), { value: pinned });
  }

  const checkWindows = () => {
    if (target()) for (const window of BrowserWindow.getAllWindows()) verify(window);
  };
  screen.on("display-added", checkWindows);
  screen.on("display-removed", (_event, removed) => {
    if (removed && String(removed.id) === pinned) block("The selected Sidecar was disconnected.");
    else checkWindows();
  });
  screen.on("display-metrics-changed", checkWindows);
  app.on("browser-window-created", (_event, window) => guard(window));

  // Native file pickers have no dependable display affinity. Drivers replace
  // these methods with their own fixture-specific simulations before use.
  const picker = (): never => {
    block("Unexpected native picker. Provide an explicit QA fixture.");
    throw new Error("Native pickers are blocked for Sidecar QA.");
  };
  dialog.showOpenDialog = dialog.showSaveDialog = picker;
  dialog.showOpenDialogSync = dialog.showSaveDialogSync = picker;
  return true;
}
