import path from "node:path";
import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { UpdateService, updateTarget } from "./update-service";

/** Only the primary workspace can request a check. No renderer-supplied file or URL. */
export function registerUpdateBridge(
  owner: () => BrowserWindow | null,
  trusted: (event: IpcMainInvokeEvent) => void,
  installedBuild: number | null,
) {
  const service = new UpdateService({
    profile: app.getPath("userData"),
    installedBuild,
    installedVersion: app.getVersion(),
    platform: updateTarget(process.platform, process.arch),
    // Electron detects package identity, including sideloaded MSIX test builds.
    windowsPackage: process.platform === "win32" && process.windowsStore === true,
    notify(state) {
      const window = owner();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send("loci:updates:changed", state);
    },
    open: (address) => shell.openExternal(address),
    async choose(release) {
      const window = owner();
      if (!window || window.isDestroyed()) return null;
      const result = await dialog.showOpenDialog(window, {
        title: "Verify Loci download",
        defaultPath: path.join(app.getPath("downloads"), release.file),
        buttonLabel: "Verify",
        properties: ["openFile", "dontAddToRecent"],
        filters: [{ name: "Loci download", extensions: [path.extname(release.file).slice(1)] }],
      });
      if (result.canceled || result.filePaths.length !== 1 || window !== owner() || window.isDestroyed()) return null;
      return result.filePaths[0];
    },
  });

  const handle = (name: string, arity: number, run: (...args: unknown[]) => unknown) => {
    ipcMain.handle("loci:updates:" + name, (event, ...args) => {
      trusted(event);
      if (args.length !== arity) throw new Error("Invalid update request.");
      return run(...args);
    });
  };
  handle("state", 0, () => service.snapshot());
  handle("configure", 2, (channel, automatic) => service.configure(channel, automatic));
  handle("check", 0, () => service.check());
  handle("release", 1, (tag) => service.open(tag, false));
  handle("download", 1, (tag) => service.open(tag, true));
  handle("verify", 1, (tag) => service.verify(tag));
  app.once("will-quit", () => service.stop());
  return service;
}
