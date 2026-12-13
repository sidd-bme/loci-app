import { dialog } from "electron";
import { randomUUID } from "node:crypto";
import type { EngineWorkerClient } from "./worker-client";

interface Grant {
  token: string;
  project: string;
  epoch: number;
  path: string;
  sha256: string;
  expires: number;
}

const hash = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const files = [{ name: "Loci cell model", extensions: ["locicells"] }];
const keys = (data: object) => Object.keys(data).sort().join(",");

/** The web contents see an expiring choice and a card. Only the main process holds the path. */
export class TrainingPackages {
  private pending: Grant | null = null;
  reset() { this.pending = null; }

  async transfer(worker: Pick<EngineWorkerClient, "request">, project: string, epoch: number,
    current: () => boolean, operation: string, data: Record<string, unknown>) {
    const prior = this.pending;
    this.reset();
    function check() {
      if (!current()) throw new Error("The study changed. Select the model again.");
    }
    check();
    if (operation === "training_package_choose" && !keys(data)) {
      const picked = await dialog.showOpenDialog({
        title: "Inspect a Loci cell model", properties: ["openFile"], filters: files,
      });
      if (picked.canceled || picked.filePaths.length !== 1) return null;
      check();
      const path = picked.filePaths[0];
      const info = await worker.request<{ sha256: string; bytes: number; card: object }>(
        "research_training_inspect", { project, path }, 0);
      check();
      if (!hash(info?.sha256) || !Number.isSafeInteger(info.bytes) || info.bytes < 1 ||
          !info.card || typeof info.card !== "object")
        throw new Error("The model package could not be verified.");
      const token = randomUUID();
      this.pending = { path, project, epoch, token, sha256: info.sha256, expires: Date.now() + 900_000 };
      return { token, sha256: info.sha256, bytes: info.bytes, card: info.card };
    }
    if (operation === "training_package_import" && keys(data) === "confirm,rights,sha256,token" &&
        data.confirm === true && prior && prior.project === project && prior.epoch === epoch &&
        data.sha256 === prior.sha256 && prior.token === data.token && Date.now() < prior.expires) {
      const reply = await worker.request<{ model: { origin: string; package_sha256: string } }>(
        "research_training_import", { project, path: prior.path, confirm: true,
          sha256: prior.sha256, rights: data.rights }, 0);
      check();
      if (reply?.model?.origin !== "import" || reply.model.package_sha256 !== prior.sha256)
        throw new Error("The registered model does not match the selected package.");
      return { model: reply.model };
    }
    if (operation === "training_package_export" && keys(data) === "confirm,model_id,weights_sha256" &&
        data.confirm === true && typeof data.model_id === "string" && /^[a-f0-9]{32}$/u.test(data.model_id) &&
        hash(data.weights_sha256)) {
      const picked = await dialog.showSaveDialog({
        title: "Export private cell model", defaultPath: "Loci cells.locicells", filters: files,
      });
      if (picked.canceled || !picked.filePath) return null;
      check();
      const reply = await worker.request<{ sha256: string; weights_sha256: string }>(
        "research_training_export", { project, path: picked.filePath, confirm: true,
          model_id: data.model_id, weights_sha256: data.weights_sha256 }, 0);
      check();
      if (!hash(reply?.sha256) || reply.weights_sha256 !== data.weights_sha256)
        throw new Error("The export receipt does not match this model.");
      return { sha256: reply.sha256, weights_sha256: reply.weights_sha256 };
    }
    throw new Error("Select this exact model again and confirm its use.");
  }
}
