"""Shared integrity hooks for method and annotation-derived results.

Dispatch is code-owned. A kind or provenance marker activates validation, so
renaming only one cannot bypass the scientific contract at a storage boundary.
"""

from __future__ import annotations

from .producer_capabilities import EDITABLE_EXTENSION_KINDS, validate_remeasurement


def validator(record):
    provenance = record.get("provenance", {})
    annotation = record.get("kind") in {"annotation-agreement", "annotation-reference"} or any(
        key in provenance for key in ("annotation_evaluation", "annotation_reference")
    )
    method = record.get("kind") == "controlled-method" or "controlled_method" in provenance
    puncta = provenance.get("puncta")
    stack_spots = (
        "spotiflow_detections" in provenance
        or record.get("kind") == "puncta-centers-3d"
        or (
            isinstance(puncta, dict)
            and (
                puncta.get("output") == "centers"
                or puncta.get("schema") in {"loci.stack-spots/v1", "loci.stack-spotiflow/v1"}
            )
        )
    )
    edited_child = record.get("parent_id") is not None and (
        (
            record.get("kind") == "corrected-labels"
            and isinstance(provenance.get("correction"), dict)
        )
        or (
            record.get("kind") == "remeasured-labels"
            and isinstance(provenance.get("remeasurement"), dict)
        )
        or (
            record.get("kind") == "annotated-result"
            and isinstance(provenance.get("annotations"), list)
        )
    )
    tapenade = record.get("kind") == "tapenade-nuclei-3d" or (
        "tapenade" in provenance and not edited_child
    )
    stardist2d = record.get("kind") == "stardist-nuclei-2d" or (
        "stardist2d" in provenance and not edited_child
    )
    instanseg = record.get("kind") in {"instanseg-nuclei-2d", "instanseg-cells-2d"} or (
        "instanseg" in provenance and not edited_child
    )
    plantseg = record.get("kind") == "plantseg-cells-3d" or (
        "plantseg" in provenance and not edited_child
    )
    microsam = record.get("kind") == "microsam-box-2d" or (
        "microsam" in provenance and not edited_child
    )
    care = record.get("kind") == "care-planaria-restoration-3d" or "care_planaria" in provenance
    livecell = record.get("kind") == "livecell-cells-2d" or (
        "livecell" in provenance and not edited_child
    )
    specialist = record.get("kind") in {
        "specialist-histology-2d",
        "specialist-detections-2d",
        "specialist-restoration-2d",
        "specialist-maps-2d",
        "specialist-maps-3d",
    } or ("specialist" in provenance and not edited_child)
    embryo = (
        record.get("kind") == "embryo-boundary-probability-3d" or "embryo_boundary" in provenance
    )
    if (
        sum(
            (
                specialist,
                embryo,
                livecell,
                annotation,
                method,
                tapenade,
                stack_spots,
                stardist2d,
                instanseg,
                plantseg,
                microsam,
                care,
            )
        )
        > 1
    ):
        raise ValueError("A result cannot combine incompatible derived scientific contracts")
    if stack_spots:
        from . import research_stack_spots

        return research_stack_spots
    if tapenade:
        from . import tapenade_workbench

        return tapenade_workbench
    if microsam:
        from . import microsam_workbench

        return microsam_workbench
    if specialist:
        from . import specialist_workbench

        return specialist_workbench
    if embryo:
        from . import embryo_workbench

        return embryo_workbench
    if care:
        from . import care_planaria_workbench

        return care_planaria_workbench
    if plantseg:
        from . import plantseg_workbench

        return plantseg_workbench
    if livecell:
        from . import livecell_workbench

        return livecell_workbench
    if instanseg:
        from . import instanseg_workbench

        return instanseg_workbench
    if stardist2d:
        from . import stardist2d_workbench

        return stardist2d_workbench
    if annotation:
        from . import research_annotation_evaluation

        return research_annotation_evaluation
    if method:
        from . import research_methods

        return research_methods
    return None


def validate_remeasured_array(record, labels):
    """The receipt binds label values. The separate artifact digest covers the file."""
    from .research_annotations import label_array_sha256

    if record["provenance"]["remeasurement"]["labels_sha256"] != label_array_sha256(labels):
        raise ValueError("Remeasured labels do not match their receipt")


def validate_project(project, record, *, arrays=False, check=None, working_bytes=None):
    if record.get("kind") == "remeasured-labels" or "remeasurement" in record.get("provenance", {}):
        validate_remeasurement(record, project._result_envelope(record.get("parent_id")))
        if record["kind"] == "remeasured-labels" and arrays is not False:
            labels = (
                project.load_array(record["arrays"]["labels"])
                if arrays is True
                else arrays["labels"]
            )
            validate_remeasured_array(record, labels)
    module = validator(record)
    if module is None:
        return
    module.project_parents(project, record, check=check)
    module.validate_source(record, project.source(record["source_id"]))
    if arrays is not False:
        module.validate_project_arrays(
            project,
            record,
            arrays=None if arrays is True else arrays,
            check=check,
            working_bytes=working_bytes,
        )


def validate_crossrefs(record, sources, results):
    if record.get("kind") == "remeasured-labels" or "remeasurement" in record.get("provenance", {}):
        parent = results.get(record.get("parent_id"))
        if parent is None:
            raise ValueError("Remeasurement parent is unavailable")
        validate_remeasurement(record, parent)
    module = validator(record)
    if module is not None:
        module.validate_parents(record, results)
        module.validate_source(record, sources[record["source_id"]])


def validate_arrays(record, arrays, *, parents=None, check=None):
    if record.get("kind") == "remeasured-labels":
        validate_remeasured_array(record, arrays["labels"])
    module = validator(record)
    if module is not None:
        module.validate_arrays(record, arrays, parents=parents, check=check)


def refuse_edit(record):
    module = validator(record)
    if module is not None:
        if record["kind"] in EDITABLE_EXTENSION_KINDS:
            return
        if record["kind"] == "care-planaria-restoration-3d":
            raise ValueError("The CARE restoration and its detector input are immutable.")
        raise ValueError(
            "This saved method or annotation report is immutable. "
            "Edit its input labels or annotations and create a new result."
        )
