import { MODEL_WORKFLOW_COVERAGE } from "./model-workflow-coverage";
import { MODEL_LIBRARY_ENTRIES } from "./model-library";
import { modelSelection } from "./model-selection";
import { isSpecialist, specialist, specimenChannel } from "./specialists";

/** Public catalog metadata shared with the offline CLI and assistant guide. */
export function modelGuideProfiles() {
  return MODEL_LIBRARY_ENTRIES.map((entry) => ({
    id: entry.id,
    name: entry.title,
    task: entry.taskCategory,
    execution: entry.filterGroup,
    ...(entry.localAlternative ? { local_alternative: entry.localAlternative } : {}),
    selection: modelSelection(entry),
    target: entry.target,
    input: entry.inputContract,
    ...(entry.workbenchRoute.kind === "specialist" && isSpecialist(entry.id)
      ? { dimensions: specialist(entry.id).fixed_shape.length === 3 ? "3D" : "2D",
        ...(specimenChannel(entry.id) ? { declaration: { declared_specimen: specimenChannel(entry.id)!.value } } :
          specialist(entry.id).family === "histology" ? { declaration: { declared_stain: "hematoxylin-eosin" } } : {}) } : {}),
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
