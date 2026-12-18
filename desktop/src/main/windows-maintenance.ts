import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { App } from "electron";

/** Installer events run in a separate Electron process, sometimes while Loci is open. */
export function isolateWindowsMaintenance(app: Pick<App, "getPath" | "setPath" | "once">) {
  const root = mkdtempSync(path.join(app.getPath("temp"), "loci-maintenance-"));
  const original = lstatSync(root, { bigint: true });
  app.once("quit", () => {
    try {
      const current = lstatSync(root, { bigint: true });
      if (original.ino && original.dev === current.dev && original.ino === current.ino &&
          current.isDirectory() && !current.isSymbolicLink()) {
        rmSync(root, { recursive: true, force: true });
      }
    } catch {
      // A lock can outlive Chromium. Never retry against a path in another session.
    }
  });
  app.setPath("userData", root);
  app.setPath("sessionData", root);
}
