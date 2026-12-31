import {
  MODEL_LIBRARY_TASK_LABELS,
  type ModelLibraryEntry,
  type ModelLibraryFilterGroup,
  type ModelLibraryTaskFilter,
} from "../../shared/model-library";
import type { ModelZooExampleRegistry } from "./examples";
import { modelSelection } from "../../shared/model-selection";

export function normalizeModelZooQuery(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
}

function modelZooMatch(
  entry: Readonly<ModelLibraryEntry>,
  tokens: readonly string[],
  examples?: ModelZooExampleRegistry,
): "exact" | "partial" | null {
  if (!tokens.length) return "partial";
  const selection = modelSelection(entry);
  const name = tokens.join(" ");
  if (entry.id === name || normalizeModelZooQuery(entry.title) === name ||
      selection.variants.some(v => v.id === name || normalizeModelZooQuery(v.name) === name ||
        normalizeModelZooQuery(v.checkpoint) === name)) {
    return "exact";
  }
  const example = examples?.[entry.id];
  const haystack = [
    selection.evidence_label,
    selection.local_baseline ?? "",
    ...selection.variants.flatMap(variant => [variant.id, variant.name, variant.checkpoint, variant.architecture]),
    entry.id,
    entry.title,
    entry.subtitle,
    entry.summary,
    entry.cardSummary,
    entry.target,
    entry.modalitySummary,
    entry.taskCategory,
    MODEL_LIBRARY_TASK_LABELS[entry.taskCategory],
    entry.taskLabel,
    entry.modalityTags.join(" "),
    entry.filterGroup,
    entry.executionMode,
    entry.executionBadge,
    entry.executionShortLabel,
    entry.publisherBadge,
    entry.workbenchRoute.actionLabel,
    entry.workbenchRoute.inspectorLocation,
    entry.artifact.artifactId,
    entry.artifact.fileName,
    entry.artifact.version,
    entry.citation.authors,
    entry.citation.venue,
    entry.citation.doi,
    entry.primaryLink.label,
    entry.primaryLink.hostLabel,
    entry.searchTerms.join(" "),
    example?.credit.subject ?? "",
    example?.credit.attribution ?? "",
    example?.credit.modelVersion ?? "",
  ]
    .join(" ")
    .normalize("NFKC")
    .toLowerCase();
  return tokens.every(token => haystack.includes(token)) ? "partial" : null;
}

export function tokenizeModelZooQuery(query: string): string[] {
  return normalizeModelZooQuery(query).split(" ").filter(Boolean);
}

export function matchesModelZooQuery(
  entry: Readonly<ModelLibraryEntry>,
  query: string,
  examples?: ModelZooExampleRegistry,
): boolean {
  return modelZooMatch(entry, tokenizeModelZooQuery(query), examples) !== null;
}

export function filterModelZooEntries(
  entries: readonly Readonly<ModelLibraryEntry>[],
  filterGroup: ModelLibraryFilterGroup,
  query: string,
  examples?: ModelZooExampleRegistry,
  taskFilter: ModelLibraryTaskFilter = "all",
): ReadonlyArray<Readonly<ModelLibraryEntry>> {
  const tokens = tokenizeModelZooQuery(query);
  const exact: Readonly<ModelLibraryEntry>[] = [], partial: Readonly<ModelLibraryEntry>[] = [];
  for (const entry of entries) {
    if (filterGroup !== "all" && entry.filterGroup !== filterGroup) continue;
    if (taskFilter !== "all" && entry.taskCategory !== taskFilter) continue;
    const match = modelZooMatch(entry, tokens, examples);
    if (match) (match === "exact" ? exact : partial).push(entry);
  }
  return exact.concat(partial);
}

export interface ModelZooFilterCounts {
  readonly all: number;
  readonly local: number;
  readonly external: number;
}

export function countModelZooEntries(
  entries: readonly Readonly<ModelLibraryEntry>[],
  query: string,
  examples?: ModelZooExampleRegistry,
  taskFilter: ModelLibraryTaskFilter = "all",
): ModelZooFilterCounts {
  let all = 0;
  let local = 0;
  let external = 0;
  const tokens = tokenizeModelZooQuery(query);
  for (const entry of entries) {
    if (taskFilter !== "all" && entry.taskCategory !== taskFilter) continue;
    if (!modelZooMatch(entry, tokens, examples)) continue;
    all += 1;
    if (entry.filterGroup === "local") local += 1;
    else external += 1;
  }
  return { all, local, external };
}
