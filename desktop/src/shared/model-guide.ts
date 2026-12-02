import { MODEL_LIBRARY_ENTRIES } from "./model-library";

/** Public catalog metadata shared with the offline CLI and assistant guide. */
export function modelGuideProfiles() {
  return MODEL_LIBRARY_ENTRIES.map((entry) => ({
    id: entry.id,
    name: entry.title,
    task: entry.taskCategory,
    execution: entry.filterGroup,
    target: entry.target,
    input: entry.inputContract,
    output: entry.taskSummary,
    workspace: entry.workbenchRoute.inspectorLocation,
    action: entry.workbenchRoute.actionLabel,
    version: entry.artifact.version,
    weights_license: entry.rights.weightsLicense,
    publication: entry.citation.doi,
    publication_status: entry.citation.publicationStatus,
  }));
}
