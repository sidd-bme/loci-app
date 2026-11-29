import { randomUUID } from "node:crypto";
import { dialog } from "electron";
import { CYTASSIST_RELINK_ROLES } from "../shared/cytassist-relink";
import type { CytAssistRelinkPreview, CytAssistRelinkReceipt } from "../shared/cytassist-relink";
import type { EngineWorkerClient } from "./worker-client";

type StudyBinding = { project: string; epoch: number; assertCurrent: () => void };
type Plan = { project: string; epoch: number; id: string; root: string; plan: string; token: string };

const ID = /^[0-9a-f]{32}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;

export class CytAssistRelink {
  private pending: Plan | null = null;

  clear(): void {
    this.pending = null;
  }

  async preview(worker: EngineWorkerClient, study: StudyBinding, id: unknown): Promise<CytAssistRelinkPreview | null> {
    this.clear();
    if (typeof id !== "string" || !ID.test(id)) throw new Error("Select a registered spatial section.");
    const picked = await dialog.showOpenDialog({
      title: "Choose moved CytAssist acquisition folder",
      properties: ["openDirectory"],
      buttonLabel: "Preview folder",
    }).catch(() => { throw new Error("Could not choose the acquisition folder."); });
    study.assertCurrent();
    if (picked.canceled || picked.filePaths.length !== 1) return null;
    const root = picked.filePaths[0];
    const response = await worker.request<{ id?: unknown; roles?: Record<string, unknown>; plan?: unknown }>(
      "research_cytassist_relink_preview", { project: study.project, id, root }, 0,
    );
    study.assertCurrent();

    const roles = {} as CytAssistRelinkPreview["roles"];
    if (response?.id !== id) throw new Error("The preview did not match the selected spatial section.");
    for (const role of CYTASSIST_RELINK_ROLES) {
      const state = response.roles?.[role];
      if (state !== "matched" && state !== "changed" && state !== "missing" && state !== "unreadable") {
        throw new Error("The spatial relink preview was invalid.");
      }
      roles[role] = state;
    }
    const plan = response.plan;
    if (plan === null) return { id, roles, token: null };
    if (typeof plan !== "string" || !DIGEST.test(plan) ||
        CYTASSIST_RELINK_ROLES.some((role) => roles[role] !== "matched")) {
      throw new Error("The spatial relink preview was invalid.");
    }

    const token = randomUUID();
    this.pending = { project: study.project, epoch: study.epoch, id, root, plan, token };
    return { id, roles, token };
  }

  async apply(worker: EngineWorkerClient, study: StudyBinding, token: unknown): Promise<CytAssistRelinkReceipt> {
    const pending = this.pending;
    if (!pending || pending.token !== token || pending.project !== study.project || pending.epoch !== study.epoch) {
      throw new Error("Preview the acquisition folder again before applying the relink.");
    }
    this.clear();
    study.assertCurrent();
    const { project, id, root, plan } = pending;
    const receipt = await worker.request<Partial<CytAssistRelinkReceipt>>(
      "research_cytassist_relink_apply", { project, id, root, plan }, 0,
    );
    study.assertCurrent();
    if (receipt?.id !== id || typeof receipt.source_id !== "string" || !ID.test(receipt.source_id)) {
      throw new Error("The relink receipt did not match the selected spatial section.");
    }
    return { id, source_id: receipt.source_id };
  }
}
