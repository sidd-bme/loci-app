import guide from "../../../engine/src/loci_engine/workbench_guide.json";
import { CELLPOSE_ZOO_FAMILY } from "../shared/cellpose-zoo-family";
import {
  MODEL_LIBRARY_ENTRIES, type ModelLibraryEntry, type ModelLibrarySelectionId, type ModelLibraryWorkbenchRouteKind,
} from "../shared/model-library";
import { MICROSAM_ID } from "../shared/microsam";
import { MICROSAM_OPTIONS } from "../shared/microsam-zoo-family";
import { STARDIST2D_DEFAULT_ID } from "../shared/stardist2d";
import { STAR_CHOICES } from "../shared/stardist-zoo-family";
import { SPOTIFLOW_DEFAULT_ID } from "../shared/spotiflow";
import { isSpotiflow3D } from "../shared/spotiflow3d";
import { SPOTIFLOW_FAMILY, type SpotiflowVariant } from "../shared/spotiflow-zoo-family";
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
  if (!imageOpen && tab === "Spatial expression") return "Open tissue_hires_image.png first";
  if (!imageOpen) return "Open an image";
  if (requires === "time-series-or-results" && !hasStudyResults && frames < 2) {
    return "Requires a time series or timed results";
  }
  return null;
}

export function toolHelp(tab: WorkbenchTab) {
  return guide.tools[tab].description;
}

export type ImageTask = "Annotate" | "Temporal" | "Info" | "Population";

// Navigation only. Use declared frames and the current selection, never image content.
export function imageTask(frames: number, selectedResult: "Info" | "Population" | null) {
  if (!selectedResult && (!Number.isSafeInteger(frames) || frames < 1)) return;
  const tab: ImageTask = selectedResult ?? (frames > 1 ? "Temporal" : "Annotate");
  return { tab, label: guide.tools[tab].label };
}

// Keep the most frequently paired tasks together. No second copy of their labels or grants.
export const ANALYSIS_SECTIONS = [
  { title: "Prepare & run", tabs: ["Analyze", "Process", "Registration", "Workflow", "Model"] },
  { title: "Segment", tabs: ["2D nuclei", "Nuclei and cells", "µSAM box prompt", "Phase-contrast cells", "Image models", "Tissue model"] },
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
type Command = keyof typeof guide.commands;
export interface DiscoveryActions {
  onVendor?: () => void;
  commands?: Partial<Record<Command, { open: () => void; issue?: string | null }>>;
  onModel?: (id?: ModelLibrarySelectionId) => void;
  modelIssue?: (route: ModelLibraryWorkbenchRouteKind, id: ModelLibrarySelectionId) => string | null;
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

const commands = (Object.keys(guide.commands) as Command[]).map(id => {
  const command = guide.commands[id];
  return { id, ...command, index: searchIndex(command.label, command.keywords + " " + command.description) };
});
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
function checkpoints(entry: Readonly<ModelLibraryEntry>) {
  const option = (id: ModelLibrarySelectionId, label: string, terms: string, target = entry.target,
    route = entry.workbenchRoute.kind) => ({ id, label, target, route, terms });
  switch (entry.id) {
    case "cellpose-sam-v2":
      return (["cellpose-sam-v2", "cellpose-sam"] as const).map(id => {
        const item = CELLPOSE_ZOO_FAMILY[id];
        return option(id, item.title, item.checkpoint + " count cells segment", entry.target, item.route);
      });
    case MICROSAM_ID:
      return MICROSAM_OPTIONS.map(item => option(item.id,
        "µSAM " + (item.em ? "EM organelles " : "light microscopy ") + item.label,
        [item.artifact, item.artifactId, item.intendedUse].join(" "), item.intendedUse));
    case STARDIST2D_DEFAULT_ID:
      return STAR_CHOICES.map(item => option(item.id, "StarDist 2D " + item.name, "fluorescence nuclei"));
    case SPOTIFLOW_DEFAULT_ID:
      return (Object.keys(SPOTIFLOW_FAMILY) as SpotiflowVariant[]).map(id => {
        const item = SPOTIFLOW_FAMILY[id];
        const target = isSpotiflow3D(id) ? "Fluorescent spots in a Z stack" : "Fluorescent spots in one plane";
        return option(id, "Spotiflow " + item.label, item.filename + " puncta " + (isSpotiflow3D(id) ? "3D" : "2D"), target);
      });
    default:
      return [option(entry.id, entry.title, entry.searchTerms.join(" "))];
  }
}

// A panel may own dozens of models. Only index the terms of this checkpoint.
const models = MODEL_LIBRARY_ENTRIES.flatMap(entry => checkpoints(entry).map(option => ({
  ...option,
  external: entry.filterGroup === "external",
  index: searchIndex(option.label, [option.id, option.terms, option.target, entry.taskCategory,
    entry.filterGroup === "external" ? "external import" : "local model",
  ].join(" ")),
})));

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
  // Commands lead to a window or a method within a panel. Never run an analysis from search.
  if (words.length && actions.commands) {
    for (const command of commands) {
      const action = actions.commands[command.id];
      if (!action) continue;
      const rank = score(command.index);
      if (rank < 0) continue;
      const requirement = command.requires === "image" ? issue("Analyze") : null;
      matches.push({ score: rank, item: {
        id: "command-" + command.id, label: command.label, detail: command.detail,
        description: command.description, open: action.open, issue: requirement ?? action.issue ?? null,
      } });
    }
  }
  for (const tool of tasks) {
    // A scratch assay is the experiment. Scratch U-Net is one way to obtain its masks.
    const scratchAssay = tool.tab === "Wound" && (words.join(" ") === "scratch" || words.join(" ") === "scratch assay");
    const rank = scratchAssay ? 100 : score(tool.index);
    if (rank < 0) continue;
    const vendor = tool.tab === "Vendor import" && actions.onVendor &&
      (words.some(word => ["lif", "czi", "nd2", "leica", "zeiss", "nikon", "vendor", "bioformats", "lambda", "emission", "wavelength"].includes(word))
        || words.join(" ").includes("bio formats"));
    const recentIndex = query.trim() ? -1 : recent.indexOf(tool.tab);
    const reason = issue(tool.tab);
    const workspaceIndex = reason ? -1 : workspace.indexOf(tool.tab);
    const contextual = !reason && !query.trim() && suggested === tool.tab;
    const detail = recentIndex >= 0 ? `Recent in ${tool.group}`
      : workspaceIndex >= 0 ? `${tool.group} in workspace`
      : contextual ? `${tool.group} for ${suggested === "Info" ? "selected result" : "this image"}` : tool.group;
    const priority = recentIndex >= 0 ? 1 + workspace.length + recent.length - recentIndex
      : workspaceIndex >= 0 ? 1 + workspace.length - workspaceIndex : contextual ? 1 : rank;
    matches.push({ score: vendor ? 100 : priority, item: {
      id: tool.tab, label: vendor ? "Open vendor file" : tool.label, detail, issue: reason,
      description: vendor ? "Inspect a Leica emission scan or convert a LIF, CZI or ND2 file." : tool.description,
      open: vendor ? actions.onVendor! : () => select(tool.tab),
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
    const requestedId = query.trim().toLowerCase();
    for (const model of models) {
      // Preserve the complete ID before prefix matching can tie a sibling or a tool.
      const rank = model.id === requestedId ? 101 : score(model.index);
      if (rank < 0) continue;
      // A profile is always readable, even if its action cannot run on this image.
      const note = actions.modelIssue?.(model.route, model.id);
      const detail = ["Model Zoo", model.external && "External", note].filter(Boolean).join(", ");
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
