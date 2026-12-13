import type { CellposeProfileId } from "../shared/contracts";
import { workspaceTools, type RuntimeAction, type SetupChoice, type SetupSnapshot, type ToolGroup, type WorkProfile } from "../shared/setup";

export const toolDetails: Record<ToolGroup, [string, string]> = {
  "cell-analysis": ["Cells and plates", "Segmentation, phase contrast, tracking and measurements"],
  "pathology-large-2d": ["Tissue and slides", "Whole slides, colour separation and tissue regions"],
  "scientific-volumes": ["Volumes and registration", "3D nuclei, registration and restoration"],
  "remote-compute": ["Remote compute", "Prepared clusters and remote jobs"],
  spatial: ["Spatial expression", "CytAssist spots linked to tissue images"],
};
export const professions: [WorkProfile, string, string, ToolGroup[]][] = [
  ["cells", "Cell biology", "Count cells and follow changes across fields or time.", ["cell-analysis"]],
  ["histology", "Histology and pathology", "Explore slides, separate stains and annotate tissue.", ["pathology-large-2d"]],
  ["neuroscience", "Neuroscience", "Align volumes and inspect nuclei in 3D.", ["scientific-volumes"]],
  ["spatial", "Spatial biology", "Compare tissue morphology with spatial expression.", ["spatial", "pathology-large-2d"]],
  ["facility", "Imaging core facility", "Inspect diverse acquisitions and prepare reproducible exports.", [...workspaceTools]],
];
export const checkpoints: [CellposeProfileId, string][] = [
  ["cellpose-sam", "Cellpose-SAM original"], ["cellpose-sam-v2", "Cellpose-SAM v2"],
];
export const runtimeLabels: Record<RuntimeAction, string> = {
  offline: "Install from file", download: "Download and install", repair: "Recheck and repair from cache",
  enable: "Enable", disable: "Disable", "clear-cache": "Clear cached pack", pin: "Pin version",
  unpin: "Unpin version", remove: "Remove worker",
};
export const targetLabels = { local: "This computer", remote: "Remote only", both: "Both" };
export const emptyChoice: SetupChoice = { schema: "loci.setup/v1", mode: "skip", execution: "local", tools: [], profiles: [] };
export function toggle<T>(items: T[], id: T): T[] {
  return items.includes(id) ? items.filter(x => x !== id) : [...items, id];
}
export function recommended(profiles: WorkProfile[]) {
  return [...new Set(professions.flatMap(([id,,, groups]) => profiles.includes(id) ? groups : []))];
}
export function bytes(n: number | null) {
  if (n === null) return "Unknown";
  if (!n) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1024 ** 2) return Math.ceil(n / 1024) + " KiB";
  return n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + " GiB" : (n / 1024 ** 2).toFixed(1) + " MiB";
}
export function plan(snapshot: SetupSnapshot, action: RuntimeAction | null, weights: CellposeProfileId[]) {
  const r = snapshot.runtime;
  const installing = action === "offline" || action === "download" || action === "repair";
  const size = weights.reduce((sum, w) => sum + snapshot.modelBytes[w], 0);
  const transfer = size + (action === "download" ? r.downloadBytes ?? 0 : 0);
  const prepared = r.bundled || installing || action === "enable" ||
    (r.enabled && action !== "disable" && action !== "remove");
  const peak = (installing ? (r.requiredBytes ?? 0) + (r.cached && action !== "repair" ? r.downloadBytes ?? 0 : 0) : 0)
    + size + Math.max(0, ...weights.map(w => snapshot.modelBytes[w]));
  return { installing, transfer, prepared, peak, size, needsConsent: installing || weights.length > 0,
    short: r.availableBytes !== null && peak > r.availableBytes };
}
