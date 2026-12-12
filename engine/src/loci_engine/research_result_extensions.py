"""Shared integrity hooks for method and annotation-derived results.

Dispatch is code-owned. A kind or provenance marker activates validation, so
renaming only one cannot bypass the scientific contract at a storage boundary.
"""

from __future__ import annotations


def validator(record):
    provenance = record.get("provenance", {})
    annotation = record.get("kind") in {"annotation-agreement", "annotation-reference"} or any(
        key in provenance for key in ("annotation_evaluation", "annotation_reference")
    )
    method = record.get("kind") == "controlled-method" or "controlled_method" in provenance
    tapenade = record.get("kind") == "tapenade-nuclei-3d" or "tapenade" in provenance
    edited_child = record.get("parent_id") is not None and (
        (
            record.get("kind") == "corrected-labels"
            and isinstance(provenance.get("correction"), dict)
        )
        or (
            record.get("kind") == "annotated-result"
            and isinstance(provenance.get("annotations"), list)
        )
    )
    stardist2d = record.get("kind") == "stardist-nuclei-2d" or (
        "stardist2d" in provenance and not edited_child
    )
    instanseg = record.get("kind") in {"instanseg-nuclei-2d", "instanseg-cells-2d"} or (
        "instanseg" in provenance and not edited_child
    )
    plantseg = record.get("kind") == "plantseg-cells-3d" or "plantseg" in provenance
    microsam = record.get("kind") == "microsam-box-2d" or (
        "microsam" in provenance and not edited_child
    )
    care = record.get("kind") == "care-planaria-restoration-3d" or "care_planaria" in provenance
    livecell = record.get("kind") == "livecell-cells-2d" or "livecell" in provenance
    embryo = (
        record.get("kind") == "embryo-boundary-probability-3d" or "embryo_boundary" in provenance
    )
    if (
        sum(
            (
                embryo,
                livecell,
                annotation,
                method,
                tapenade,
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
    if tapenade:
        from . import tapenade_workbench

        return tapenade_workbench
    if microsam:
        from . import microsam_workbench

        return microsam_workbench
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


def validate_project(project, record, *, arrays=False, check=None, working_bytes=None):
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
    module = validator(record)
    if module is not None:
        module.validate_parents(record, results)
        module.validate_source(record, sources[record["source_id"]])


def validate_arrays(record, arrays, *, parents=None, check=None):
    module = validator(record)
    if module is not None:
        module.validate_arrays(record, arrays, parents=parents, check=check)


def refuse_edit(record):
    module = validator(record)
    if module is not None:
        if record["kind"] in {
            "microsam-box-2d",
            "stardist-nuclei-2d",
            "instanseg-nuclei-2d",
            "instanseg-cells-2d",
        }:
            return
        if record["kind"] == "care-planaria-restoration-3d":
            raise ValueError("The CARE restoration and its detector input are immutable.")
        if record["kind"] == "plantseg-cells-3d":
            raise ValueError("The PlantSeg prediction and raw crop measurements are immutable.")
        if record["kind"] == "tapenade-nuclei-3d":
            raise ValueError("The Tapenade prediction and raw measurements are immutable.")
        raise ValueError(
            "This saved method or annotation report is immutable. "
            "Edit its input labels or annotations and create a new result."
        )
