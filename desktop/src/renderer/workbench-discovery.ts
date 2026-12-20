import guide from "../../../engine/src/loci_engine/workbench_guide.json";
import { CELLPOSE_ZOO_FAMILY } from "../shared/cellpose-zoo-family";
import {
  MODEL_LIBRARY_ENTRIES, type ModelLibrarySelectionId, type ModelLibraryWorkbenchRouteKind,
} from "../shared/model-library";
import type { SetupChoice, ToolGroup } from "../shared/setup";

export type WorkbenchTab = keyof typeof guide.tools;
export const GROUPS = ["View", "Annotate", "Analyze", "Results"] as const;
export type Group = typeof GROUPS[number];

interface Destination {
  tab: WorkbenchTab;
  label: string;
  group: Group;
  description: string;
  advanced?: boolean;
  keywords: string;
  operations: string[];
  models: string[];
  requires: "image" | "none" | "time-series-or-results";
}

export const TOOLS = (Object.keys(guide.tools) as WorkbenchTab[]).map((tab): Destination => {
  const tool = guide.tools[tab];
  const { group, requires } = tool;
  if (!(group === "View" || group === "Annotate" || group === "Analyze" || group === "Results") ||
      !(requires === "image" || requires === "none" || requires === "time-series-or-results")) {
    throw new Error("Unknown workbench destination in offline guide");
  }
  return { ...tool, group, tab, requires };
});

export function panelIssue(tab: WorkbenchTab, imageOpen: boolean, hasStudyResults: boolean, frames: number) {
  const { requires } = guide.tools[tab];
  if (requires === "none") return null;
  if (!imageOpen) return "Open an image";
  if (requires === "time-series-or-results" && !hasStudyResults && frames < 2) {
    return "Requires a time series or timed results";
  }
  return null;
}

export function toolHelp(tab: WorkbenchTab) {
  return guide.tools[tab].description;
}

export type ImageTask = "Annotate" | "Temporal" | "Info";

// Navigation only. Use declared frames and the current selection, never image content.
export function imageTask(frames: number, selectedResult: boolean) {
  if (!selectedResult && (!Number.isSafeInteger(frames) || frames < 1)) return;
  const tab: ImageTask = selectedResult ? "Info" : frames > 1 ? "Temporal" : "Annotate";
  return { tab, label: guide.tools[tab].label };
}

// Keep the most frequently paired tasks together. No second copy of their labels or grants.
export const ANALYSIS_SECTIONS = [
  { title: "Prepare & run", tabs: ["Analyze", "Process", "Registration", "Workflow", "Model"] },
  { title: "Segment", tabs: ["2D nuclei", "Nuclei and cells", "µSAM box prompt", "Phase-contrast cells", "Tissue model"] },
  { title: "Volumes", tabs: ["3D nuclei", "3D plant cells", "3D restoration", "Embryo boundaries", "Brain extraction"] },
  { title: "Measure", tabs: ["Quantify", "Morphology", "Detected points", "Spatial expression"] },
  { title: "Time & prediction", tabs: ["Temporal", "Wound", "Virtual stain"] },
  { title: "Connections", tabs: ["Agent", "Remote"] },
] as const satisfies ReadonlyArray<{ title: string; tabs: readonly WorkbenchTab[] }>;

export interface LocalResult {
  id: string;
  label: string;
  detail: string;
  open: () => void;
  issue: string | null;
}
export interface DiscoveryActions {
  onModel?: (id?: ModelLibrarySelectionId) => void;
  modelIssue?: (route: ModelLibraryWorkbenchRouteKind) => string | null;
  onSettings?: () => void;
  onGuide?: () => void;
  results?: () => LocalResult[];
}

interface SearchEntry {
  id: string;
  label: string;
  detail: string;
  description: string;
  issue: string | null;
  open: () => void;
}

function tokens(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().replaceAll("μ", "micro").match(/[\p{L}\p{N}]+/gu) ?? [];
}

function searchIndex(label: string, aliases: string) {
  const title = tokens(label);
  return { title, terms: [...title, ...tokens(aliases)] };
}

const tasks = TOOLS.map(tool => ({
  ...tool,
  index: searchIndex(tool.label, [tool.tab, tool.group, tool.keywords, tool.description, ...tool.operations, ...tool.models].join(" ")),
}));
// These are navigation shortcuts only. The active image still determines prerequisites.
const workspaceTasks: Record<ToolGroup, WorkbenchTab[]> = {
  "cell-analysis": ["Analyze", "Phase-contrast cells", "Temporal", "Study"],
  "pathology-large-2d": ["Annotate", "Epidermis", "Tissue model"],
  "scientific-volumes": ["Registration", "3D nuclei", "3D restoration", "Brain extraction"],
  "remote-compute": ["Remote"],
  spatial: ["Spatial expression"],
};
const models = MODEL_LIBRARY_ENTRIES.flatMap(entry => {
  const options: { id: ModelLibrarySelectionId; label: string; route: ModelLibraryWorkbenchRouteKind; checkpoint: string }[] =
    entry.id === "cellpose-sam-v2"
      ? (["cellpose-sam-v2", "cellpose-sam"] as const).map(id => ({ id, label: CELLPOSE_ZOO_FAMILY[id].title, ...CELLPOSE_ZOO_FAMILY[id] }))
      : [{ id: entry.id, label: entry.title, route: entry.workbenchRoute.kind, checkpoint: "" }];
  const related = TOOLS.find(tool => tool.models.includes(entry.id));
  return options.map(option => ({
    ...option,
    external: entry.filterGroup === "external",
    target: entry.target,
    index: searchIndex(option.label, [option.id, option.checkpoint, entry.target, entry.taskCategory,
      entry.filterGroup === "external" ? "external import" : "local model",
      entry.filterGroup !== "external" && entry.id !== "cellpose-sam-v2" ? related?.keywords : "",
      entry.id === "cellpose-sam-v2" ? "count cells segment" : "",
    ].join(" ")),
  }));
});

/** Build local-only navigation actions on demand. Opening a match never provisions or runs a model. */
export function findDestinations(
  query: string,
  issue: (tab: WorkbenchTab) => string | null,
  select: (tab: WorkbenchTab) => void,
  actions: DiscoveryActions,
  recent: readonly WorkbenchTab[] = [],
  setup: SetupChoice | null = null,
  suggested?: ImageTask,
): SearchEntry[] {
  const words = tokens(query);
  const workspace = !query.trim() && setup && setup.mode !== "skip"
    ? setup.tools.flatMap(group => workspaceTasks[group]) : [];
  const matches: { score: number; item: SearchEntry }[] = [];
  const score = ({ title, terms }: ReturnType<typeof searchIndex>) => {
    if (!query.trim()) return 0;
    if (!words.length || !words.every(word => terms.some(term => term.startsWith(word)))) return -1;
    if (title.join(" ") === words.join(" ")) return 100;
    return words.reduce((sum, word) => sum + (title.includes(word) ? 8 : title.some(t => t.startsWith(word)) ? 4 : terms.includes(word) ? 2 : 1), 0);
  };
  for (const tool of tasks) {
    const rank = score(tool.index);
    if (rank < 0) continue;
    const recentIndex = query.trim() ? -1 : recent.indexOf(tool.tab);
    const reason = issue(tool.tab);
    const workspaceIndex = reason ? -1 : workspace.indexOf(tool.tab);
    const contextual = !reason && !query.trim() && suggested === tool.tab;
    const detail = recentIndex >= 0 ? "Recent · " + tool.group
      : workspaceIndex >= 0 ? "Workspace · " + tool.group
      : contextual ? (suggested === "Info" ? "Selected result" : "This image") + " · " + tool.group : tool.group;
    const priority = recentIndex >= 0 ? 1 + workspace.length + recent.length - recentIndex
      : workspaceIndex >= 0 ? 1 + workspace.length - workspaceIndex : contextual ? 1 : rank;
    matches.push({ score: priority, item: {
      id: tool.tab, label: tool.label, detail, description: tool.description, issue: reason,
      open: () => select(tool.tab),
    } });
  }
  const addAction = (label: string, aliases: string, detail: string, open?: () => void) => {
    if (!open) return;
    const rank = score(searchIndex(label, aliases));
    if (rank >= 0) matches.push({ score: rank, item: { id: label, label, detail, description: label, issue: null, open } });
  };
  addAction("Model Zoo", "browse models library catalog checkpoints weights install", "Catalog", actions.onModel);
  addAction("Settings", "preferences theme appearance colors density text size font", "Application", actions.onSettings);
  addAction("User guide", "documentation help manual shortcuts keyboard", "Offline", actions.onGuide);
  if (query.trim() && actions.onModel) {
    for (const model of models) {
      const rank = score(model.index);
      if (rank < 0) continue;
      // A profile is always readable, even if its action cannot run on this image.
      const note = actions.modelIssue?.(model.route);
      const detail = ["Model Zoo", model.external && "External", note].filter(Boolean).join(" · ");
      matches.push({ score: rank, item: {
        id: model.id, label: model.label, description: model.target, issue: null, detail, open: () => actions.onModel?.(model.id),
      } });
    }
  }
  if (query.trim() && actions.results) {
    for (const result of actions.results()) {
      const rank = score(searchIndex(result.label, "result " + result.detail));
      if (rank < 0) continue;
      matches.push({ score: rank, item: { ...result, id: "result-" + result.id, description: result.detail } });
    }
  }
  return matches.sort((a, b) => b.score - a.score).map(({ item }) => item);
}
