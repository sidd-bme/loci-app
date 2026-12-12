import { MODEL_WORKFLOW_COVERAGE } from "./model-workflow-coverage";
import { MODEL_LIBRARY_ENTRIES } from "./model-library";
import { modelSelection } from "./model-selection";

/** Public catalog metadata shared with the offline CLI and assistant guide. */
export function modelGuideProfiles() {
  return MODEL_LIBRARY_ENTRIES.map((entry) => ({
    id: entry.id,
    name: entry.title,
    task: entry.taskCategory,
    execution: entry.filterGroup,
    selection: modelSelection(entry),
    target: entry.target,
    input: entry.inputContract,
    output_summary: entry.outputSummary,
    output: entry.taskSummary,
    workspace: entry.workbenchRoute.inspectorLocation,
    action: entry.workbenchRoute.actionLabel,
    version: entry.artifact.version,
    runtime_requirement: entry.artifact.runtimeRequirement,
    verification: entry.verificationDetail,
    workflowCoverage: MODEL_WORKFLOW_COVERAGE[entry.id],
    code_license: entry.rights.codeLicense,
    weights_license: entry.rights.weightsLicense,
    training_data: entry.rights.trainingDataLineage,
    redistribution: entry.rights.redistribution,
    commercial_use: entry.rights.commercialUse,
    limitations: entry.limitations,
    publication: entry.citation.doi,
    publication_status: entry.citation.publicationStatus,
  }));
}
