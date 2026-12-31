"""Validated task semantics for the native research workbench.

This is the common engine boundary consumed by desktop, CLI and bounded agent
clients. Private picker/provisioning operations live outside ``execute``. All
image input is resolved from project-scoped source/result identities.
"""

from __future__ import annotations

import base64
import hashlib
import io
import math
from collections import OrderedDict
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import asdict
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from PIL import Image

from .local_memory import MAX_LOCAL_WORKING_BYTES
from .models import ENGINE_VERSION
from .native_image import MAX_NATIVE_READ_BUDGET_BYTES, NativeImageSession, NativeSelection
from .quantitative import (
    DEFAULT_WORKING_BYTES,
    MAX_WORKING_BYTES,
    Geometry,
    apply_marker_gates,
    colocalisation,
    exact_keys,
    finite_number,
    integer,
    measure_objects,
    process_scalar,
    segment_scalar,
    validate_array,
    validate_processing_steps,
)
from .research_operations import OPERATION_CATALOG
from .research_project import (
    ResearchProject,
    canonical_json,
    checked_id,
    checked_text,
    validate_source_calibration,
)
from .research_recipe_guide import require_reusable_recipe
from .study_analysis import validate_sample_metadata

if TYPE_CHECKING:
    from .research_activity import ActivityCursor
    from .spotiflow import _VerifiedTable

MAX_VIEW_EDGE = 2048
MAX_VIEW_CHANNELS = 16


def _study_object_producer(project: ResearchProject, result: dict) -> dict:
    """Resolve the labels whose area or volume is retained by a derived table.

    These operations add columns. In particular, the perinuclear channel
    describes the reporter, not the image used to segment the nuclei.
    """
    from .research_morphometrics import MAX_ANCESTORS

    seen = set()
    while result["kind"] in {
        "perinuclear-enrichment",
        "controlled-method",
        "morphometrics",
        "spatial-distance-bands",
    }:
        link = result["provenance"].get("parent_result")
        if (
            result["id"] in seen
            or len(seen) >= MAX_ANCESTORS
            or not isinstance(link, dict)
            or result.get("parent_id") != link.get("result_id")
        ):
            raise ValueError("Study measurements require their exact underlying label result")
        seen.add(result["id"])
        parent = project.result(checked_id(link.get("result_id")))
        if (
            parent["revision_hash"] != link.get("revision_hash")
            or any(parent[key] != result[key] for key in ("source_id", "source_sha256"))
            or parent["arrays"]["labels"]["sha256"] != result["arrays"]["labels"]["sha256"]
        ):
            raise ValueError("Study measurement source, labels or parent revision changed")
        result = parent
    # Remeasurement replaces measurement_channels, including in later edits.
    # For InstanSeg that list was also the ordered model input at prediction.
    p = result["provenance"]
    if "instanseg" in p and "remeasurement" in p:
        pair = p.get("instanseg_pair") or {}
        original = project.result(checked_id(pair.get(p.get("instanseg_layer"))))
        if (
            original["kind"] not in {"instanseg-cells-2d", "instanseg-nuclei-2d"}
            or any(original[key] != result[key] for key in ("source_id", "source_sha256"))
            or original["arrays"]["input_planes"] != result["arrays"].get("input_planes")
            or any(
                original["provenance"][key] != p.get(key)
                for key in (
                    "instanseg",
                    "instanseg_layer",
                    "instanseg_pair",
                    "selection",
                    "geometry",
                    "channel_metadata",
                )
            )
        ):
            raise ValueError("Study measurements require the original InstanSeg input planes")
        return original
    return result


def _study_measurement_records(
    project: ResearchProject, result_ids: Any, label: str, *, provisional: bool = False
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if (
        not isinstance(result_ids, list)
        or not 1 <= len(result_ids) <= 10_000
        or any(not isinstance(result_id, str) for result_id in result_ids)
        or len(set(result_ids)) != len(result_ids)
    ):
        raise ValueError(f"Choose a unique bounded set of {label} result revisions")
    from .experiment_intensity import study_measurement_identity

    sample_documents = {item["id"]: item for item in project.documents("sample")}
    records: list[dict[str, Any]] = []
    bindings: list[dict[str, Any]] = []
    for result_id in result_ids:
        result = project.result(checked_id(result_id))
        if result.get("schema") == "loci.research-result/v2":
            raise ValueError(
                "Large results support indexed object review and CSV export; "
                "pooled study comparisons are not yet supported"
            )
        review = project.review_state(result_id)
        if not provisional and (not review or review["disposition"] == "pending"):
            raise ValueError(
                "Study comparisons require reviewed or explicitly excluded result revisions"
            )
        sample = sample_documents.get(result["source_id"])
        if sample is None and not provisional:
            raise ValueError("Assign study/sample metadata to every selected source")
        metadata = validate_sample_metadata(sample["data"]).to_dict() if sample else None
        provenance = result["provenance"]
        measurements = provenance.get("measurements")
        if (
            not isinstance(measurements, list)
            or (not measurements and "labels" not in result["arrays"])
            or result["kind"] in {"annotation-reference", "annotation-agreement"}
        ):
            raise ValueError("Choose results with object measurements for a study summary")
        excluded = review is not None and review["disposition"] == "excluded"
        identity = (
            None
            if excluded
            else study_measurement_identity(
                _study_object_producer(project, result), project.source(result["source_id"])
            )
        )
        comparison_scope = {
            "selection": provenance.get("selection"),
            "geometry": provenance["geometry"],
        }
        records.append(
            {
                "source_id": result["source_id"],
                "result_id": result_id,
                "revision_hash": result["revision_hash"],
                "review": review,
                "metadata": metadata,
                "sample_revision": sample["revision"] if sample else None,
                "objects": measurements,
                "producer_identity": identity,
                "method": provenance.get("recipe_sha256")
                or hashlib.sha256(canonical_json(provenance.get("recipe")).encode()).hexdigest(),
                "run_scope": canonical_json(
                    {
                        "axes": provenance["geometry"]["axes"],
                        "measurement_basis": provenance.get("measurement_basis"),
                    }
                ),
                "excluded": excluded,
            }
        )
        bindings.append(
            {
                "result_id": result_id,
                "revision_hash": result["revision_hash"],
                "source_id": result["source_id"],
                "source_sha256": result["source_sha256"],
                "review": review,
                "sample_document": {"revision": sample["revision"], "data": metadata}
                if sample
                else None,
                "scope": comparison_scope,
            }
        )
    return records, bindings


def geometry_from_dict(value: dict[str, Any]) -> Geometry:
    exact_keys(value, {"axes", "affine", "unit", "frame"}, "geometry")
    try:
        return Geometry(
            value["axes"],
            tuple(tuple(row) for row in value["affine"]),
            value["unit"],
            value.get("frame", "image"),
        )
    except (KeyError, TypeError) as exc:
        raise ValueError("A complete explicit geometry is required") from exc


def runtime_record() -> dict[str, Any]:
    import scipy
    import skimage

    return {
        "engine": ENGINE_VERSION,
        "numpy": np.__version__,
        "scipy": scipy.__version__,
        "scikit_image": skimage.__version__,
        "requested_device": "auto",
        "resolved_device": "cpu",
        "backend": "numpy-scipy-cpu",
        "fallback_reason": None,
        "scientific_validation": "unvalidated-research-method",
    }


def _png(array: np.ndarray) -> str:
    output = io.BytesIO()
    Image.fromarray(array).save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii")


def _result_image(pixels: np.ndarray, preview_edge: int | None):
    """Only the composited agent view may shrink. Geometry describes the stored array."""
    if preview_edge is None:
        return {"image": _png(pixels)}
    edge = integer(preview_edge, "max_size", 64, MAX_VIEW_EDGE)
    image = Image.fromarray(pixels)
    native = image.size
    image.thumbnail((edge, edge), Image.Resampling.BOX, reducing_gap=None)
    return {
        "image": _png(np.asarray(image)),
        "rendered": {
            "width": image.width,
            "height": image.height,
            "display_only": True,
            "resampling": "box" if image.size != native else "none",
        },
    }


def display_scalar(
    array: np.ndarray,
    display: dict[str, Any] | None = None,
    *,
    working_bytes: int = DEFAULT_WORKING_BYTES,
) -> tuple[np.ndarray, dict[str, Any]]:
    array = validate_array(array, working_bytes=working_bytes)
    if array.ndim != 2:
        raise ValueError("Display requires an explicit plane or projection")
    values = display or {}
    exact_keys(values, {"low", "high", "gamma", "color", "visible", "channel"}, "channel display")
    low = finite_number(values.get("low", float(array.min())), "display low", -1e30, 1e30)
    high = finite_number(values.get("high", float(array.max())), "display high", -1e30, 1e30)
    if high < low or (high == low and "high" in values):
        raise ValueError("Display high must exceed display low")
    gamma = finite_number(values.get("gamma", 1.0), "display gamma", 0.1, 10)
    if "visible" in values and not isinstance(values["visible"], bool):
        raise ValueError("Channel visibility must be boolean")
    color = values.get("color", "#ffffff")
    if not isinstance(color, str) or len(color) != 7 or not color.startswith("#"):
        raise ValueError("Channel display color must be an RGB hex value")
    try:
        rgb = np.array([int(color[n : n + 2], 16) for n in (1, 3, 5)]) / 255
    except ValueError as exc:
        raise ValueError("Invalid channel display color") from exc
    normalized = (
        np.zeros_like(array, dtype=np.float64)
        if high == low
        else np.clip((array.astype(np.float64) - low) / (high - low), 0, 1)
    )
    normalized = normalized ** (1 / gamma)
    if not values.get("visible", True):
        normalized.fill(0)
    return normalized[..., None] * rgb, {
        "low": low,
        "high": high,
        "gamma": gamma,
        "color": color,
        "visible": values.get("visible", True),
        "basis": "display-only; analysis values unchanged",
        "auto_algorithm": "selected-plane-min-max"
        if "low" not in values and "high" not in values
        else None,
    }


def result_working_bytes(result: dict[str, Any]) -> int:
    """Return the validated working memory budget for a result.

    Falls back to DEFAULT_WORKING_BYTES for legacy records.
    """
    if not isinstance(result, dict):
        raise ValueError("Result must be a dictionary")
    provenance = result.get("provenance")
    if not isinstance(provenance, dict):
        raise ValueError("Result provenance must be a dictionary")

    # Saved local inference allowances travel with the original result and its
    # edited children. Reading them grants no authority to rerun on this host.
    kind = result.get("kind")
    profile = provenance.get("profile")
    tissue = provenance.get("tissue_model")
    local_cellpose = (
        kind in ("cellpose-segmentation", "corrected-labels", "annotated-result")
        and isinstance(profile, dict)
        and profile.get("backend_kind") == "cellpose"
        and "cellpose" not in provenance
        and "remote_attachment" not in provenance
    )
    local_puma = (
        kind in ("tissue-model-regions", "corrected-labels")
        and isinstance(tissue, dict)
        and tissue.get("schema") == "loci.puma-tissue-result/v1"
        and "remote_attachment" not in provenance
    )
    inference_budgets: list[tuple[str, int]] = []

    # 1. resource_guard container
    if "resource_guard" in provenance:
        guard = provenance["resource_guard"]
        if not isinstance(guard, dict):
            raise ValueError("resource_guard must be a dictionary")
        if "working_memory_limit_bytes" in guard:
            val = integer(
                guard["working_memory_limit_bytes"],
                "working_bytes",
                1024,
                MAX_LOCAL_WORKING_BYTES if local_cellpose else MAX_WORKING_BYTES,
            )
            inference_budgets.append(("resource_guard", val))

    # 2. recipe container
    if "recipe" in provenance:
        recipe = provenance["recipe"]
        if not isinstance(recipe, dict):
            raise ValueError("recipe must be a dictionary")
        if "working_bytes" in recipe:
            val = integer(
                recipe["working_bytes"],
                "working_bytes",
                1024,
                MAX_WORKING_BYTES,
            )
            inference_budgets.append(("recipe", val))

    # 3. direct working_bytes in provenance (e.g. imported ONNX model)
    if "working_bytes" in provenance:
        val = integer(
            provenance["working_bytes"],
            "working_bytes",
            1024,
            MAX_LOCAL_WORKING_BYTES if local_puma else MAX_WORKING_BYTES,
        )
        inference_budgets.append(("provenance", val))

    # 4. accepted_request container
    if "accepted_request" in provenance:
        accepted = provenance["accepted_request"]
        if not isinstance(accepted, dict):
            raise ValueError("accepted_request must be a dictionary")
        if "working_bytes" in accepted:
            val = integer(
                accepted["working_bytes"],
                "working_bytes",
                1024,
                MAX_LOCAL_WORKING_BYTES if local_cellpose else MAX_WORKING_BYTES,
            )
            inference_budgets.append(("accepted_request", val))

    # 5. correction container (distinct operation budget, must be valid if present)
    if "correction" in provenance:
        correction = provenance["correction"]
        if not isinstance(correction, dict):
            raise ValueError("correction must be a dictionary")
        if "working_memory_limit_bytes" in correction:
            integer(
                correction["working_memory_limit_bytes"],
                "working_bytes",
                1024,
                MAX_WORKING_BYTES,
            )
        if "working_bytes" in correction:
            integer(
                correction["working_bytes"],
                "working_bytes",
                1024,
                MAX_WORKING_BYTES,
            )

    if inference_budgets:
        first_source, first_val = inference_budgets[0]
        for src, val in inference_budgets[1:]:
            if val != first_val:
                raise ValueError(
                    "Conflicting working memory budget declarations: "
                    f"{first_source} has {first_val} but {src} has {val}"
                )
        return first_val

    return DEFAULT_WORKING_BYTES


def _derived_result_summary(result, *, defer_agreement):
    from .research_result_extensions import validator

    if result["kind"] in {"temporal-tracking", "tracking"}:
        # This graph has no per-object measurement rows. Expose just its dimensions
        # in the result list, leaving identities, coordinates and edits in the study.
        graph = result["provenance"]["tracking"]
        return {
            "tracking_summary": {
                "frame_count": len(graph["frames"]),
                "track_count": len(graph["trajectories"]),
                "association_count": len(graph["edges"]),
                "edited": "track_correction" in result["provenance"],
            }
        }
    if defer_agreement:
        inputs = result["provenance"]["annotation_evaluation"]["inputs"]
        return {"annotation_agreement_inputs": inputs}
    extension = validator(result)
    return extension.public_summary(result) if extension is not None else {}


def result_summary(
    result: dict[str, Any],
    review: dict[str, Any] | None = None,
    *,
    defer_agreement: bool = False,
) -> dict[str, Any]:
    from .research_perinuclear import nucleus_result_eligible
    from .research_result_context import method_label

    provenance = result["provenance"]
    imported = provenance.get("external_labels")
    label_import = (
        {
            **{
                key: imported[key]
                for key in (
                    "file_name",
                    "producer",
                    "format",
                    "profile",
                    "source_sha256",
                    "file_sha256",
                    "original_dtype",
                    "shape",
                )
            },
            **({"handoff": imported["handoff"]} if "handoff" in imported else {}),
        }
        if imported
        else None
    )
    return {
        "perinuclear_nuclei_eligible": nucleus_result_eligible(result),
        **({"perinuclear": provenance["perinuclear"]} if "perinuclear" in provenance else {}),
        **({"spatial": provenance["spatial"]} if "spatial" in provenance else {}),
        **({"morphometrics": provenance["morphometrics"]} if "morphometrics" in provenance else {}),
        **_derived_result_summary(result, defer_agreement=defer_agreement),
        **(
            {
                "tissue_model": {
                    key: provenance["tissue_model"][key]
                    for key in ("schema", "label_semantics", "preview")
                }
            }
            if "tissue_model" in provenance
            else {}
        ),
        **({"label_import": label_import} if label_import else {}),
        "id": result["id"],
        "source_id": result["source_id"],
        "kind": result["kind"],
        "method_label": method_label(result),
        "created_at": result["created_at"],
        "parent_id": result["parent_id"],
        "revision_hash": result["revision_hash"],
        "source_sha256": result["source_sha256"],
        "arrays": result["arrays"],
        "geometry": provenance.get("geometry"),
        "selection": provenance.get("selection"),
        **(
            {"channel_mapping": provenance["channel_mapping"]}
            if "channel_mapping" in provenance
            else {}
        ),
        "object_count": result.get("object_count", len(provenance.get("measurements", []))),
        "schema": result["schema"],
        "working_bytes": result_working_bytes(result),
        "review": review,
    }


class Workbench:
    def __init__(self, project: ResearchProject):
        self.project = project
        self.activity_cursor: ActivityCursor | None = None
        self.sessions: OrderedDict[str, Any] = OrderedDict()
        self._spotiflow_index: _VerifiedTable | None = None
        self.instrument = None
        self.training_display = None
        self.microsam_session = None

    def channel_metadata(self, source_id: str) -> dict[str, Any]:
        from .research_channels import channel_metadata

        return channel_metadata(self.project, source_id)

    def close(self) -> None:
        self.activity_cursor = None
        self.instrument = None
        self.training_display = None
        self.microsam_session = None
        self._spotiflow_index = None
        for session in self.sessions.values():
            session.close()
        self.sessions.clear()

    def snapshot(self) -> dict[str, Any]:
        return self._snapshot(navigation=False)

    def navigation_snapshot(self) -> dict[str, Any]:
        """List history metadata for tiled results and saved annotation agreements."""
        return self._snapshot(navigation=True)

    def _snapshot(self, *, navigation: bool) -> dict[str, Any]:
        from .agent_sessions import agent_sessions_snapshot
        from .research_action_registry import operation_catalog
        from .research_jobs import public_job
        from .research_workspace_records import ordered_sources, read_visibility

        visibility = read_visibility(self.project)
        hidden_sources = visibility["data"]["sources"]
        hidden_results = visibility["data"]["results"]
        sources = ordered_sources(visibility["data"], self.project.list_sources())

        def disclosed(result_id, source_id):
            return source_id not in hidden_sources or result_id in hidden_results

        if navigation:
            results, project_summary, jobs = self._navigation_results(disclosed)
        else:
            results = []
            for record in self.project.iter_results(include=disclosed, defer_native_volume=True):
                history = self.project._bound_review_history(record["id"], record["revision_hash"])
                results.append(result_summary(record, history[-1] if history else None))
            project_summary = self.project.summary()
            jobs = self.project.list_jobs()
        documents = self.project.documents_by_kinds(
            ("sample", "recipe", "display", "channels", "selection", "comparison")
        )
        return {
            "project": project_summary,
            "sources": [source for source in sources if source["id"] not in hidden_sources],
            "results": [
                result
                for result in results
                if result["id"] not in hidden_results and result["source_id"] not in hidden_sources
            ],
            "workspace": {
                "revision": visibility["revision"],
                "closed_sources": [source for source in sources if source["id"] in hidden_sources],
                "hidden_results": [result for result in results if result["id"] in hidden_results],
            },
            "samples": documents["sample"],
            "recipes": documents["recipe"],
            "displays": documents["display"],
            "channels": documents["channels"],
            "selections": documents["selection"],
            "comparisons": documents["comparison"],
            "jobs": [public_job(job) for job in jobs],
            "operations": operation_catalog(),
            "agent_sessions": agent_sessions_snapshot(self.project),
        }

    def _navigation_results(self, disclosed: Callable[[str, str], bool]):
        results = []
        models = {}
        project = self.project
        with project.connection() as connection:
            # Capture job state and the immutable publication horizon together.
            connection.execute("BEGIN")
            counts = project._counts(connection)
            jobs = project._read_jobs(connection)
            end = connection.execute("SELECT COALESCE(MAX(rowid), 0) FROM results").fetchone()[0]
        after = 0
        while after < end:
            batch = []
            with project.connection() as connection:
                # Bound the read transaction and release it before scientific
                # verification, which can take longer than a publisher may wait.
                connection.execute("BEGIN")
                start = after
                encoded_chars = 0
                for position, identity, encoded in connection.execute(
                    "SELECT rowid,id,record FROM results WHERE rowid>? AND rowid<=? "
                    "ORDER BY rowid LIMIT 16",
                    (after, end),
                ):
                    encoded_chars += len(encoded)
                    if after != start and encoded_chars > 2 * 1024**2:
                        break
                    after = position
                    record = project._decode_result(identity, encoded)
                    if disclosed(identity, checked_id(record["source_id"])):
                        history = project._read_bound_review_history(
                            connection, identity, record["revision_hash"]
                        )
                        batch.append((record, history[-1] if history else None))
                if after == start:
                    raise ValueError("Study result history changed during refresh")
            for record, review in batch:
                tiled = record.get("schema") == "loci.research-result/v2"
                agreement = (
                    record.get("schema") == "loci.research-result/v1"
                    and record["kind"] == "annotation-agreement"
                )
                project._validate_result_record(
                    record,
                    None,
                    not (
                        agreement or record["kind"] in {"tapenade-nuclei-3d", "plantseg-cells-3d"}
                    ),
                    tiled_catalog=tiled,
                )
                summary = result_summary(record, review, defer_agreement=agreement)
                # Only this local projection may include a private model name.
                # Search, MCP and method provenance use the fixed vocabulary.
                provenance = record["provenance"]
                if (
                    record["kind"] == "segmentation"
                    and "cell_model" in provenance
                    and isinstance(provenance.get("segmentation"), dict)
                    and provenance["segmentation"].get("method") == "trained_cells"
                ):
                    from .training_runs import navigation_model_name

                    name = navigation_model_name(project, provenance["cell_model"], models)
                    if name:
                        summary["trained_model_name"] = name
                        summary["trained_model_sha256"] = provenance["cell_model"]["model_sha256"]
                if tiled:
                    # The renderer uses grid geometry for navigation. Tile manifests
                    # remain on disk until the selected revision is read.
                    summary["arrays"] = {
                        name: {key: grid[key] for key in ("shape", "dtype")}
                        for name, grid in record["arrays"].items()
                    }
                results.append(summary)
        return results, {**project.meta, "counts": counts}, jobs

    def import_native(
        self,
        path: str,
        *,
        name: str | None = None,
        series: int = 0,
        relative_path: str | None = None,
        legacy_tiff_pixels: bool = False,
        acquisition_identity: str | None = None,
    ) -> dict[str, Any]:
        if acquisition_identity is not None and Path(path).suffix.lower() not in {".lif", ".czi"}:
            raise ValueError("Choose the inspected acquisition.")
        if Path(path).is_dir():
            if series != 0 or acquisition_identity is not None:
                raise ValueError("Use an explicit image group for OME-Zarr selection")
            source, session = self.project._register_zarr_source(path, name=name)
            self._remember(source["id"], session)
            return source
        if Path(path).suffix.lower() in {".svs", ".ndpi"}:
            from .slide_adapter import SlideAdapter

            if series != 0:
                raise ValueError("Whole-slide import requires series zero")
            session = SlideAdapter(path)
            kind = "whole_slide"
            metadata = session.public_metadata()
        else:
            session = NativeImageSession(
                path,
                series=series,
                imagej_calibration=lambda: (
                    not legacy_tiff_pixels and self.project._use_imagej_calibration(path)
                ),
            )
            kind = "native"
            metadata = asdict(session.metadata)
        try:
            if acquisition_identity is not None:
                session.verify_acquisition(acquisition_identity)
            if not name and metadata.get("format") in {"LIF", "CZI"}:
                name = f"{Path(path).name[:224]} (series {series + 1})"
            source = self.project.register_source(
                path,
                session.metadata.sha256,
                metadata,
                name=name,
                source_kind=kind,
                relative_path=relative_path,
                publication_guard=session.validate_source
                if acquisition_identity is not None
                else None,
            )
            self._remember(source["id"], session)
            return source
        except BaseException:
            session.close()
            raise

    def _remember(self, source_id: str, session: NativeImageSession) -> None:
        old = self.sessions.pop(source_id, None)
        if old and old is not session:
            old.close()
        self.sessions[source_id] = session
        while len(self.sessions) > 4:
            self.sessions.popitem(last=False)[1].close()

    def _session(self, source_id: str, *, check=None) -> NativeImageSession:
        source = self.project.source(source_id)
        validate_source_calibration(source)
        if source.get("locator_state") == "relink-required":
            raise ValueError(
                "Source locator is unavailable after interchange; relink an exact local copy"
            )
        kind = source.get("source_kind")
        if kind not in {"native", "whole_slide", "ome_zarr", "medical"}:
            raise ValueError("This source has no supported viewer reader")
        session = self.sessions.get(source_id)
        if (
            kind == "native"
            and isinstance(session, NativeImageSession)
            and session._path != Path(source["private_path"])
        ):
            self.sessions.pop(source_id).close()
            session = None
        if kind == "ome_zarr":
            from .zarr_adapter import ZarrAdapter

            if session is not None and not (
                isinstance(session, ZarrAdapter) and session._matches_registered_source(source)
            ):
                self.sessions.pop(source_id).close()
                session = None
        cold = session is None
        if cold:
            if kind == "medical":
                from .viewer_medical import MedicalViewerSession

                session = MedicalViewerSession(
                    source["private_medical_selection"],
                    expected_source_identity="sha256:" + source["sha256"],
                )
            elif kind == "ome_zarr":
                session = ZarrAdapter(
                    **source["private_zarr_selection"], expected_sha256=source["sha256"]
                )
            elif kind == "whole_slide":
                from .slide_adapter import SlideAdapter

                session = SlideAdapter(source["private_path"], expected_sha256=source["sha256"])
            else:
                session = NativeImageSession(
                    source["private_path"],
                    series=source["metadata"]["selected_series"],
                    expected_sha256=source["sha256"],
                    imagej_calibration=source["metadata"].get("format") not in {"TIFF", "BigTIFF"},
                    **({"check": check} if check is not None else {}),
                )
        try:
            if kind == "native":
                validate_source_calibration(source, asdict(session.metadata))
            elif kind == "ome_zarr" and cold:
                session._bind_registered_source(source)
        except BaseException:
            session.close()
            self.sessions.pop(source_id, None)
            raise
        self._remember(source_id, session)
        return session

    def inspect(self, source_id: str) -> dict[str, Any]:
        source = self.project.source(source_id)
        if source.get("locator_state") == "relink-required":
            raise ValueError(
                "Source locator is unavailable after interchange; relink an exact local copy"
            )
        if source.get("source_kind") in {"native", "whole_slide", "ome_zarr"}:
            metadata = asdict(self._session(source_id).metadata)
        else:
            from .medical_image import inspect_medical

            metadata = inspect_medical(source["private_medical_selection"]).to_dict()
            if metadata["source_identity"] != "sha256:" + source["sha256"]:
                raise ValueError("The medical source changed after import")
        return {"source": self.project.public_source(source), "metadata": metadata}

    def _resolve_selection(
        self, source_id: str, value: dict[str, Any] | None, *, quantitative: bool
    ) -> dict[str, Any]:
        """Resolve every omitted field once, then persist the complete selection.

        When ``quantitative=True``, preview shortcuts (coarsest pyramid level,
        mid-Z plane on multi-Z stacks, and 1024^2 origin cropping) are disabled:
        ambiguous multi-level, multi-Z, or partial-crop requests fail closed,
        and an omitted crop resolves to the full selected plane (bounded later
        by working_bytes).
        """
        value = value or {}
        exact_keys(
            value, {"x", "y", "width", "height", "t", "c", "z", "z_stop", "level"}, "selection"
        )
        source = self.project.source(source_id)
        if source.get("source_kind") in {"native", "whole_slide", "ome_zarr"}:
            metadata = self._session(source_id).metadata
            level_count = len(metadata.levels)
            if "level" in value:
                level = integer(value["level"], "level", 0, level_count - 1)
            elif quantitative:
                if level_count > 1:
                    raise ValueError(
                        "Multi-resolution images require an explicit pyramid level for "
                        "quantitative analysis (use level=0 for full resolution)"
                    )
                level = 0
            else:
                level = integer(level_count - 1, "level", 0, level_count - 1)
            dimensions = asdict(metadata.levels[level].dimensions)
        else:
            shape = source["metadata"]["shape"]
            dimensions = {
                "x": shape[-1],
                "y": shape[-2],
                "z": shape[0] if len(shape) == 3 else 1,
                "t": 1,
                "c": 1,
            }
            level = integer(value.get("level", 0), "level", 0, 0)

        crop_keys = {"x", "y", "width", "height"}
        supplied_crop = crop_keys & set(value)
        if quantitative and supplied_crop and supplied_crop != crop_keys:
            raise ValueError(
                "Quantitative crop selection requires all of x, y, width, and height, "
                "or omit all four for the full plane"
            )
        x = integer(value.get("x", 0), "x", 0, dimensions["x"] - 1)
        y = integer(value.get("y", 0), "y", 0, dimensions["y"] - 1)
        if "z" in value:
            z = integer(value["z"], "z", 0, dimensions["z"] - 1)
        elif quantitative and "z_stop" not in value and dimensions["z"] > 1:
            raise ValueError(
                "Multi-Z stacks require an explicit z plane or z/z_stop range "
                "for quantitative analysis"
            )
        else:
            z = integer(
                0 if quantitative else dimensions["z"] // 2,
                "z",
                0,
                dimensions["z"] - 1,
            )
        default_width = dimensions["x"] - x if quantitative else min(1024, dimensions["x"] - x)
        default_height = dimensions["y"] - y if quantitative else min(1024, dimensions["y"] - y)
        resolved = {
            "x": x,
            "y": y,
            "width": integer(value.get("width", default_width), "width", 1, dimensions["x"] - x),
            "height": integer(
                value.get("height", default_height), "height", 1, dimensions["y"] - y
            ),
            "z": z,
            "t": integer(value.get("t", 0), "t", 0, dimensions["t"] - 1),
            "c": integer(value.get("c", 0), "c", 0, dimensions["c"] - 1),
            "level": level,
        }
        if "z_stop" in value:
            resolved["z_stop"] = integer(value["z_stop"], "z_stop", z + 1, dimensions["z"])
        return resolved

    def selection(
        self,
        source_id: str,
        value: dict[str, Any] | None = None,
        *,
        quantitative: bool = False,
    ) -> dict[str, Any]:
        """Resolve a display/preview or explicit quantitative selection."""
        return Workbench._resolve_selection(self, source_id, value, quantitative=quantitative)

    def quantitative_selection(
        self, source_id: str, value: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        """Resolve a quantitative selection without silent preview downsampling or cropping."""
        if type(self).selection is Workbench.selection and "selection" not in self.__dict__:
            return Workbench._resolve_selection(self, source_id, value, quantitative=True)
        return self.selection(source_id, value)

    def _native_geometry(
        self, session: NativeImageSession, selection: dict[str, Any], volume: bool
    ) -> Geometry:
        from .slide_adapter import SlideAdapter
        from .zarr_adapter import ZarrAdapter

        if isinstance(session, ZarrAdapter):
            return session.geometry(selection, volume)
        if isinstance(session, SlideAdapter):
            if volume:
                raise ValueError("A whole slide cannot be treated as a Z volume")
            return session.geometry(selection)
        return session.geometry(selection, volume)

    def load_scalar(
        self,
        source_id: str,
        selection: dict[str, Any],
        *,
        strict: bool = True,
        working_bytes: int = DEFAULT_WORKING_BYTES,
        allow_rgb: bool = False,
        check: Callable[[], None] | None = None,
    ) -> tuple[np.ndarray, Geometry, dict[str, Any]]:
        if check:
            check()
        selection = self.selection(source_id, selection, quantitative=strict)
        source = self.project.source(source_id)
        volume = "z_stop" in selection
        depth = selection.get("z_stop", selection["z"] + 1) - selection["z"]
        voxels = depth * selection["height"] * selection["width"]
        integer(working_bytes, "working_bytes", 1024, MAX_WORKING_BYTES)
        required = voxels * 96
        if required > working_bytes:
            raise ValueError(
                f"Selected analysis region requires {required} bytes, exceeding its "
                f"working-memory budget of {working_bytes} bytes; "
                "reduce the crop or select a larger allowance"
            )
        if source.get("source_kind") == "medical":
            from .medical_image import read_medical

            metadata = source["metadata"]
            region = [
                slice(selection["y"], selection["y"] + selection["height"]),
                slice(selection["x"], selection["x"] + selection["width"]),
            ]
            if len(metadata["shape"]) == 3:
                region.insert(0, slice(selection["z"], selection["z"] + depth))
            result = read_medical(
                source["private_medical_selection"],
                region=tuple(region),
                expected_identity="sha256:" + source["sha256"],
                max_decoded_bytes=working_bytes,
            )
            array, geometry = result.array, result.geometry
            if not volume and array.ndim == 3:
                array = array[0]
                geometry = Geometry("YX", geometry.affine, geometry.unit, geometry.frame)
        else:
            session = self._session(source_id, check=check) if check else self._session(source_id)
            if session.metadata.dimensions.s > 1 and not allow_rgb:
                raise ValueError(
                    "RGB samples are not biological channels; choose declared stain analysis"
                )
            if strict:
                if check and isinstance(session, NativeImageSession):
                    session.verify_strict(check=check)
                else:
                    session.verify_strict()
            batch_reader = getattr(session, "region_reader", None)
            reader = (
                batch_reader() if depth > 1 and batch_reader else nullcontext(session.read_region)
            )
            with reader as read_plane:
                for index in range(depth):
                    if check:
                        check()
                    region = read_plane(
                        NativeSelection(
                            x=selection["x"],
                            y=selection["y"],
                            width=selection["width"],
                            height=selection["height"],
                            z=selection["z"] + index,
                            t=selection["t"],
                            c=selection["c"],
                            level=selection["level"],
                            series=session.metadata.selected_series,
                            budget_bytes=min(MAX_NATIVE_READ_BUDGET_BYTES, working_bytes),
                        )
                    )
                    plane = region.pixels
                    if not volume:
                        array = np.array(plane)
                    else:
                        if index == 0:
                            # Match stack's native-endian result without retaining
                            # a second volume of decoded planes alongside it.
                            array = np.empty(
                                (depth, *plane.shape), dtype=plane.dtype.newbyteorder("=")
                            )
                        if plane.shape != array.shape[1:] or not np.can_cast(
                            plane.dtype, array.dtype, casting="equiv"
                        ):
                            raise ValueError("Native scalar planes disagree on shape or dtype")
                        array[index] = plane
            geometry = self._native_geometry(session, selection, volume)
            if strict:
                if check and isinstance(session, NativeImageSession):
                    session.verify_strict(check=check)
                else:
                    session.verify_strict()
        if check:
            check()
        return array, geometry, selection

    def view(
        self, request: dict[str, Any], *, working_bytes: int = DEFAULT_WORKING_BYTES
    ) -> dict[str, Any]:
        integer(working_bytes, "working_bytes", 1024, MAX_WORKING_BYTES)
        exact_keys(request, {"source_id", "selection", "channels", "projection"}, "view")
        source_id = checked_id(request.get("source_id"))
        selection = self.selection(source_id, request.get("selection"))
        if selection["width"] > MAX_VIEW_EDGE or selection["height"] > MAX_VIEW_EDGE:
            raise ValueError(
                "A view is limited to 2048 pixels per edge; select a pyramid level or region"
            )
        source = self.project.source(source_id)
        rgb = (
            source.get("source_kind") in {"native", "whole_slide"}
            and self._session(source_id).metadata.dimensions.s > 1
        )
        channels = request.get("channels", [{"channel": selection["c"]}])
        if not isinstance(channels, list) or not 1 <= len(channels) <= MAX_VIEW_CHANNELS:
            raise ValueError("A view requires 1-16 explicit channel mappings")
        projection = request.get("projection")
        if projection is not None and (
            projection not in {"max", "mean"} or "z_stop" not in selection
        ):
            raise ValueError("Projection requires an explicit Z range and max or mean method")
        if "z_stop" in selection and projection is None:
            raise ValueError(
                "Choose an explicit projection or use linked orthogonal views for volumes"
            )
        if rgb and (len(channels) != 1 or projection is not None):
            raise ValueError(
                "RGB samples use one declared RGB display, not biological-channel compositing"
            )
        composite = np.zeros((selection["height"], selection["width"], 3), dtype=np.float64)
        display_records = []
        statistics = []
        for display in channels:
            exact_keys(display, {"channel", "low", "high", "gamma", "visible", "color"}, "display")
            selected = {**selection, "c": display.get("channel", selection["c"])}
            array, geometry, _ = self.load_scalar(
                source_id, selected, strict=False, allow_rgb=rgb, working_bytes=working_bytes
            )
            if projection is not None:
                array = (
                    np.max(array, axis=0)
                    if projection == "max"
                    else np.mean(array, axis=0, dtype=np.float64)
                )
            if rgb:
                if array.dtype != np.uint8:
                    raise ValueError("Native RGB display currently requires 8-bit samples")
                composite = array[..., :3].astype(np.float64) / 255
                if array.shape[-1] == 4:
                    composite *= array[..., 3:4] / 255
                record = {
                    "basis": "RGB samples; no biological-channel inference",
                    "icc": "unmanaged",
                }
                if source.get("source_kind") == "whole_slide":
                    region = self._session(source_id).raw_region(
                        NativeSelection(
                            **selected,
                            budget_bytes=min(MAX_NATIVE_READ_BUDGET_BYTES, working_bytes),
                        )
                    )
                    composite = region.display_rgb.astype(np.float64) / 255
                    record["icc"] = asdict(region.display_color)
                    record["level0_extent_xyxy"] = region.level0_extent_xyxy
            else:
                colored, record = display_scalar(array, display, working_bytes=working_bytes)
                composite += colored
            display_records.append({"channel": selected["c"], **record})
            statistics.append(
                {
                    "channel": selected["c"],
                    "min": float(array.min()),
                    "max": float(array.max()),
                    "mean": float(array.mean()),
                    "dtype": str(array.dtype),
                }
            )
        pixels = np.round(np.clip(composite, 0, 1) * 255).astype(np.uint8)
        return {
            "image": _png(pixels),
            # The viewport scope belongs to the request. Display mappings may
            # composite other channels; each is recorded below and must not
            # replace the active analysis channel with the last display channel.
            "selection": selection,
            "geometry": geometry.to_dict(),
            "display": display_records,
            "statistics": statistics,
            "projection": projection,
            "source_sha256": source["sha256"],
            "integrity": "stat-verified-session"
            if source.get("source_kind") == "native"
            else "full-source-manifest-sha256",
        }

    def volume_view(self, request: dict[str, Any]) -> dict[str, Any]:
        exact_keys(
            request,
            {"source_id", "selection", "crosshair", "display", "include_volume"},
            "volume view",
        )
        array, geometry, selection = self.load_scalar(
            request["source_id"], request.get("selection", {}), strict=False
        )
        if array.ndim != 3:
            raise ValueError("Linked volume view requires an explicit Z range")
        crosshair = request.get("crosshair", [n // 2 for n in array.shape])
        if not isinstance(crosshair, list) or len(crosshair) != 3:
            raise ValueError("Crosshair must be local crop Z,Y,X indices")
        z, y, x = [
            integer(v, "crosshair", 0, n - 1) for v, n in zip(crosshair, array.shape, strict=True)
        ]
        display = request.get(
            "display", {"low": float(array.min()), "high": float(array.max()) or 1}
        )
        planes = {"xy": array[z], "xz": array[:, y, :], "yz": array[:, :, x]}
        rendered = {}
        for name, plane in planes.items():
            rgb, _ = display_scalar(plane, display)
            rendered[name] = _png(np.round(rgb * 255).astype(np.uint8))
        response = {
            "planes": rendered,
            "crosshair": [z, y, x],
            "shape": list(array.shape),
            "world_xyz": geometry.world(np.array([[z, y, x]]))[0].tolist(),
            "value": float(array[z, y, x]),
            "geometry": geometry.to_dict(),
            "selection": selection,
        }
        if request.get("include_volume", False):
            strides = tuple(max(1, math.ceil(n / 96)) for n in array.shape)
            small = np.ascontiguousarray(
                array[tuple(slice(None, None, s) for s in strides)], dtype="<f4"
            )
            response["volume"] = {
                "data": base64.b64encode(small.tobytes()).decode(),
                "dtype": "float32-le",
                "shape": list(small.shape),
                "strides": list(strides),
                "purpose": "display-only-nearest-subsample",
            }
        return response

    def histology(
        self,
        request: dict[str, Any],
        *,
        preview: bool,
        job_id: str | None = None,
        publication_guard: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        from skimage.color import hdx_from_rgb, hed_from_rgb, separate_stains

        exact_keys(
            request,
            {
                "source_id",
                "selection",
                "basis",
                "component",
                "steps",
                "segmentation",
                "gates",
                "working_bytes",
            },
            "declared histology",
        )
        source_id = checked_id(request.get("source_id"))
        source = self.project.source(source_id)
        if (
            source.get("source_kind") not in {"native", "whole_slide"}
            or self._session(source_id).metadata.dimensions.s < 3
        ):
            raise ValueError("Declared stain analysis requires an RGB brightfield source")
        selection = self.quantitative_selection(source_id, request.get("selection"))
        if "z_stop" in selection:
            raise ValueError("Stain analysis requires one explicitly selected RGB plane")
        basis = request.get("basis")
        if basis not in {"H&E", "H-DAB"}:
            raise ValueError("Declare H&E or H-DAB; Loci does not infer stains")
        component = integer(request.get("component", 0), "stain component", 0, 1)
        working_bytes = integer(
            request.get("working_bytes", DEFAULT_WORKING_BYTES),
            "stain working bytes",
            1024**2,
            DEFAULT_WORKING_BYTES,
        )
        peak_bytes = selection["width"] * selection["height"] * 192
        if peak_bytes > working_bytes:
            raise ValueError("Stain analysis exceeds the working-memory budget before decode")
        names = [
            "hematoxylin-basis",
            "eosin-basis" if basis == "H&E" else "DAB-basis",
            "complementary-basis",
        ]
        gates = request.get("gates", [])
        apply_marker_gates([], gates)
        if any(gate["channel"] not in names[:2] for gate in gates):
            raise ValueError("Stain rules must reference a coordinate in the declared stain basis")
        rgb, geometry, selection = self.load_scalar(
            source_id,
            selection,
            allow_rgb=True,
            working_bytes=working_bytes,
        )
        if rgb.ndim != 3 or rgb.shape[-1] != 3 or rgb.dtype != np.uint8:
            raise ValueError(
                "Declared stain separation requires 8-bit RGB without an alpha channel"
            )
        matrix = hed_from_rgb if basis == "H&E" else hdx_from_rgb
        stains = separate_stains(rgb, matrix)
        steps = request.get("steps", [])
        processed, process_record = process_scalar(
            stains[..., component], geometry, steps, working_bytes=working_bytes
        )
        segmentation = request.get("segmentation")
        arrays = {"image": processed}
        rows = []
        segment_record = None
        if segmentation is not None:
            labels, segment_record = segment_scalar(
                processed, geometry, segmentation, working_bytes=working_bytes
            )
            arrays["labels"] = labels
            rows = apply_marker_gates(
                measure_objects(
                    labels,
                    geometry,
                    {name: stains[..., index] for index, name in enumerate(names[:2])},
                    working_bytes=working_bytes,
                ),
                request.get("gates", []),
            )
        elif request.get("gates"):
            raise ValueError("Histology gates require segmented object measurements")
        provenance = {
            "resource_estimate": {"peak_bytes": peak_bytes, "working_bytes": working_bytes},
            "geometry": geometry.to_dict(),
            "selection": selection,
            "processing": process_record,
            "segmentation": segment_record,
            "recipe": {
                key: value
                for key, value in request.items()
                if key not in {"source_id", "selection"}
            },
            "stain_separation": {
                "declared_basis": basis,
                "component": names[component],
                "matrix": matrix.tolist(),
                "method": "skimage.color.separate_stains",
                "input": "source-device-RGB; display ICC transform excluded",
            },
            "measurements": rows,
            "measurement_basis": "declared-derived-stain-coordinates-on-source-grid",
            "runtime": runtime_record(),
        }
        if preview:
            display, _ = display_scalar(processed)
            return {
                "preview": True,
                "adopted": False,
                "image": _png(np.round(display * 255).astype(np.uint8)),
                "object_count": len(rows),
                "measurements": rows[:1000],
                "provenance": {k: v for k, v in provenance.items() if k != "measurements"},
            }
        result = self.project.save_result(
            source_id=source_id,
            kind="declared-stain-analysis",
            arrays=arrays,
            provenance=provenance,
            job_id=job_id,
            publication_guard=publication_guard,
        )
        return {"result": result_summary(result), "measurements": rows[:1000]}

    def _normalize_recipe_request(
        self,
        request: dict[str, Any],
        *,
        template: bool = False,
        verify_source: bool = False,
        submitted_channels: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        exact_keys(request, {"source_id", "selection", "recipe"}, "recipe request")
        source_id = checked_id(request.get("source_id"))
        source = self.project.source(source_id)
        if verify_source:
            if source.get("source_kind") == "native":
                self._session(source_id).validate_source()
            else:
                source = self.project.source(source_id, verify=True)
        selected = self.selection(source_id, request.get("selection"), quantitative=not template)
        recipe = request.get("recipe", {})
        exact_keys(
            recipe,
            {
                "steps",
                "segmentation",
                "measurement_channels",
                "gates",
                "working_bytes",
                "references",
                "input_transform",
            },
            "recipe",
        )
        input_transform = recipe.get("input_transform")
        if input_transform is not None and input_transform != "rgb_intensity":
            raise ValueError("Choose a supported explicit input transform")
        rgb_intensity = input_transform == "rgb_intensity"
        if rgb_intensity:
            if source.get("source_kind") not in {"native", "whole_slide"} or self._session(
                source_id
            ).metadata.dimensions.s not in {3, 4}:
                raise ValueError(
                    "RGB intensity conversion requires verified interleaved RGB samples"
                )
            if "z_stop" in selected:
                raise ValueError("RGB intensity conversion currently requires one plane")
        steps = recipe.get("steps", [])
        segmentation = recipe.get("segmentation")
        dimensions = 3 if "z_stop" in selected else 2
        probe = np.ones((3,) * dimensions, dtype=np.float64)
        probe_geometry = Geometry.diagonal((1.0,) * dimensions)
        # Structure is source-independent; physical scales and resource guards
        # resolve against the exact selected grid without decoding source pixels.
        if source.get("source_kind") == "medical":
            processing_geometry = geometry_from_dict(source["metadata"]["geometry"])
            if dimensions == 2:
                processing_geometry = Geometry(
                    "YX",
                    processing_geometry.affine,
                    processing_geometry.unit,
                    processing_geometry.frame,
                )
        else:
            processing_geometry = self._native_geometry(
                self._session(source_id), selected, dimensions == 3
            )
        references = recipe.get("references", {})
        exact_keys(references, {"flatfield", "darkfield"}, "reference images")
        if rgb_intensity and references:
            raise ValueError("RGB intensity conversion does not accept scalar reference images")
        has_flatfield = isinstance(steps, list) and any(
            isinstance(step, dict) and step.get("op") == "flatfield" for step in steps
        )
        if has_flatfield != ("flatfield" in references) or (
            "darkfield" in references and not has_flatfield
        ):
            raise ValueError(
                "Flat-field processing requires an explicit flat reference; "
                "unused references are invalid"
            )
        normalized_references = {}
        for name, reference in references.items():
            exact_keys(reference, {"source_id", "selection"}, "reference binding")
            ref_id = checked_id(reference.get("source_id"))
            normalized_references[name] = {
                "source_id": ref_id,
                "selection": self.quantitative_selection(ref_id, reference.get("selection")),
            }
        validate_processing_steps(steps, geometry=processing_geometry)
        transmitted = (
            isinstance(segmentation, dict) and segmentation.get("method") == "transmitted_light"
        )
        if transmitted:
            from .transmitted_light import BYTES_PER_PIXEL, validate_settings

            if (
                dimensions != 2
                or selected["level"] != 0
                or steps
                or references
                or recipe.get("gates")
            ):
                raise ValueError(
                    "Transmitted light requires one unprocessed level-zero 2D plane without gates"
                )
            if (
                not rgb_intensity
                and source.get("source_kind") != "medical"
                and self._session(source_id).metadata.dimensions.s > 1
            ):
                raise ValueError("Transmitted light on RGB samples requires explicit rgb_intensity")
            processing_geometry.orthogonal_spacing()
            validate_settings(segmentation, selected["height"], selected["width"])
        elif segmentation is not None:
            segment_scalar(probe, probe_geometry, segmentation)
        channel_list = recipe.get("measurement_channels", [] if rgb_intensity else [selected["c"]])
        if (
            not isinstance(channel_list, list)
            or not (0 if rgb_intensity else 1) <= len(channel_list) <= 32
            or len(set(channel_list)) != len(channel_list)
        ):
            raise ValueError("Measurement channels must be a unique list of 1-32 channel indices")
        if transmitted and len(channel_list) > 16:
            raise ValueError("Transmitted light accepts up to 16 raw measurement channels")
        if rgb_intensity and channel_list:
            raise ValueError("RGB intensity measurements are derived, not biological channels")
        for channel in channel_list:
            self.quantitative_selection(source_id, {**selected, "c": channel})
        gates = recipe.get("gates", [])
        apply_marker_gates([], gates)
        if rgb_intensity and gates:
            raise ValueError("RGB intensity conversion does not accept biological marker gates")
        if gates and segmentation is None:
            raise ValueError("Marker gates require object segmentation")
        if gates:
            # An empty segmentation must not make a stale gate look applicable.
            # A returned remote job retains the verified declarations frozen at submission.
            channels = submitted_channels
            if channels is None:
                channels = self.channel_metadata(source_id)["channels"]
            measured = {
                f"{item['index'] + 1}: {item['name']}"
                for item in channels
                if item["index"] in channel_list
            }
            if any(gate["channel"] not in measured for gate in gates):
                raise ValueError(
                    "Gate references an unavailable channel measurement. "
                    "Check the selected channels and marker gates."
                )
        working_bytes = integer(
            recipe.get("working_bytes", DEFAULT_WORKING_BYTES),
            "working_bytes",
            1024,
            MAX_WORKING_BYTES,
        )
        voxels = (
            selected["width"]
            * selected["height"]
            * (selected.get("z_stop", selected["z"] + 1) - selected["z"])
        )
        estimated = voxels * (
            (BYTES_PER_PIXEL if transmitted else 96)
            + 8 * len(channel_list)
            + 16 * len(references)
            + (32 if rgb_intensity else 0)
        )
        normalized = {
            "steps": steps,
            "segmentation": segmentation,
            "measurement_channels": channel_list,
            "gates": gates,
            "working_bytes": working_bytes,
        }
        if rgb_intensity:
            normalized["input_transform"] = "rgb_intensity"
        if normalized_references:
            normalized["references"] = normalized_references
        return {
            "source_id": source_id,
            "source": source,
            "selection": selected,
            "recipe": normalized,
            "estimated_working_bytes": estimated,
            "working_bytes": working_bytes,
            "recipe_sha256": hashlib.sha256(canonical_json(normalized).encode()).hexdigest(),
            "resolved_device": "cpu",
            "scientific_validation": "unvalidated-research-method",
        }

    def validate_recipe(
        self,
        request: dict[str, Any],
        *,
        template: bool = False,
        verify_source: bool = False,
        submitted_channels: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        normalized = self._normalize_recipe_request(
            request,
            template=template,
            verify_source=verify_source,
            submitted_channels=submitted_channels,
        )
        if normalized["estimated_working_bytes"] > normalized["working_bytes"]:
            raise ValueError(
                "Recipe working-memory estimate exceeds its budget; "
                "choose a larger explicit allowance or reduce the selected crop"
            )
        return {
            "source_id": normalized["source_id"],
            "selection": normalized["selection"],
            "recipe": normalized["recipe"],
            "estimated_working_bytes": normalized["estimated_working_bytes"],
            "recipe_sha256": normalized["recipe_sha256"],
            "resolved_device": normalized["resolved_device"],
            "scientific_validation": normalized["scientific_validation"],
        }

    def recipe_preflight(self, request: dict[str, Any]) -> dict[str, Any]:
        normalized = self._normalize_recipe_request(request)
        within_budget = normalized["estimated_working_bytes"] <= normalized["working_bytes"]
        return {
            "source_id": normalized["source_id"],
            "source_sha256": normalized["source"]["sha256"],
            "selection": normalized["selection"],
            "recipe": normalized["recipe"],
            "recipe_sha256": normalized["recipe_sha256"],
            "estimated_working_bytes": normalized["estimated_working_bytes"],
            "working_bytes": normalized["working_bytes"],
            "maximum_working_bytes": MAX_WORKING_BYTES,
            "within_budget": within_budget,
            "estimate_basis": "loci.recipe-working-bytes/v1",
            "resolved_device": normalized["resolved_device"],
            "scientific_validation": normalized["scientific_validation"],
        }

    def validate_preview(self, request: dict[str, Any]) -> dict[str, Any]:
        """Accept an explicit overlay only on a native plane in a desktop preview."""
        if not isinstance(request, dict) or "include_overlay" not in request:
            return self.validate_recipe(request)
        if request["include_overlay"] is not True:
            raise ValueError("include_overlay must be true when supplied")
        validated = self.validate_recipe(
            {k: v for k, v in request.items() if k != "include_overlay"}
        )
        selection, recipe = validated["selection"], validated["recipe"]
        segmentation = recipe["segmentation"] or {}
        if (
            "z_stop" in selection
            or selection["level"] != 0
            or recipe["steps"]
            or recipe["gates"]
            or segmentation.get("method") != "components"
            or segmentation.get("threshold") != "otsu"
        ):
            raise ValueError("Comparison requires Otsu components on one native 2D plane")
        return {**validated, "include_overlay": True}

    def run_recipe(
        self,
        request: dict[str, Any],
        *,
        preview: bool = False,
        job_id: str | None = None,
        publication_guard: Callable[[], None] | None = None,
        workflow_context: dict[str, Any] | None = None,
        exploration_context: dict[str, Any] | None = None,
        exploration_details: bool = False,
    ) -> dict[str, Any]:
        validated = (
            self.validate_preview(request)
            if preview
            else self.validate_recipe(request, verify_source=True)
        )
        source_id, recipe, selection = (
            validated["source_id"],
            validated["recipe"],
            validated["selection"],
        )
        rgb_intensity = recipe.get("input_transform") == "rgb_intensity"
        array, geometry, selection = self.load_scalar(
            source_id, selection, working_bytes=recipe["working_bytes"], allow_rgb=rgb_intensity
        )
        input_record = None
        if rgb_intensity:
            import skimage
            from skimage.color import rgb2gray

            if array.dtype not in (np.dtype("uint8"), np.dtype("uint16")):
                raise ValueError("RGB intensity conversion requires unsigned 8- or 16-bit samples")
            if array.shape[-1] == 4 and np.any(array[..., 3] != np.iinfo(array.dtype).max):
                raise ValueError(
                    "RGB intensity conversion requires opaque samples; "
                    "alpha compositing is display-only"
                )
            input_record = {
                "method": "skimage.color.rgb2gray",
                "version": skimage.__version__,
                "input": "source-device RGB samples; display ICC excluded",
                "coefficients_rgb": [0.2125, 0.7154, 0.0721],
                "integer_scale": int(np.iinfo(array.dtype).max),
                "gamma_linearization": False,
                "alpha": "opaque only",
                "meaning": (
                    "derived weighted encoded RGB intensity; not biological channel intensity"
                ),
            }
            array = rgb2gray(array[..., :3])
        declarations = self.channel_metadata(source_id)
        reference_arrays, reference_records = {}, {}
        for name, reference in recipe.get("references", {}).items():
            values, ref_geometry, ref_selection = self.load_scalar(
                reference["source_id"],
                reference["selection"],
                working_bytes=recipe["working_bytes"],
            )
            if values.shape != array.shape or geometry != ref_geometry:
                raise ValueError(
                    "Reference image shape and physical grid must exactly match the selected image"
                )
            reference_arrays[name] = values
            reference_records[name] = {
                "source_id": reference["source_id"],
                "source_sha256": self.project.source(reference["source_id"])["sha256"],
                "selection": ref_selection,
            }
        processed, steps = process_scalar(
            array,
            geometry,
            recipe["steps"],
            working_bytes=recipe["working_bytes"],
            **reference_arrays,
        )
        arrays = {"image": processed}
        if rgb_intensity:
            arrays["rgb_intensity"] = array
        segment_record = None
        rows: list[dict[str, Any]] = []
        seed_points = None
        if recipe["segmentation"] is not None:
            if recipe["segmentation"].get("method") == "transmitted_light":
                from .transmitted_light import segment_transmitted

                labels, segment_record, seed_points = segment_transmitted(
                    processed,
                    geometry,
                    recipe["segmentation"],
                    working_bytes=recipe["working_bytes"],
                )
            else:
                labels, segment_record = segment_scalar(
                    processed,
                    geometry,
                    recipe["segmentation"],
                    working_bytes=recipe["working_bytes"],
                )
            arrays["labels"] = labels
            # The count-and-outline comparator never saves a result. A noisy field
            # can have tens of thousands of Otsu speckles. Avoid constructing
            # measurement rows for each or reading additional raw channels.
            if not validated.get("include_overlay"):
                names = [item["name"] for item in declarations["channels"]]
                channels = {"RGB-DERIVED:rgb_intensity": array} if rgb_intensity else {}
                for channel in recipe["measurement_channels"]:
                    raw_channel, _, _ = self.load_scalar(
                        source_id,
                        {**selection, "c": channel},
                        strict=False,
                        working_bytes=recipe["working_bytes"],
                    )
                    # Channel index makes duplicate biological names unambiguous.
                    name = f"{channel + 1}: {names[channel]}"
                    channels[name] = raw_channel
                rows = apply_marker_gates(
                    measure_objects(
                        labels, geometry, channels, working_bytes=recipe["working_bytes"]
                    ),
                    recipe["gates"],
                )
        provenance = {
            "geometry": geometry.to_dict(),
            "selection": selection,
            "recipe": recipe,
            "recipe_sha256": validated["recipe_sha256"],
            "channel_metadata": declarations,
            "processing": steps,
            "segmentation": segment_record,
            "measurements": rows,
            "measurement_basis": "raw-selected-channel-values-on-result-grid",
            "runtime": runtime_record(),
            "estimated_working_bytes": validated["estimated_working_bytes"],
        }
        if input_record is not None:
            provenance.update(
                {
                    "input_transform": input_record,
                    "derived_measurement_arrays": ["rgb_intensity"],
                    "derived_measurement_prefix": "RGB-DERIVED",
                    "measurement_basis": "derived weighted encoded RGB intensity on source grid",
                }
            )
        source_record = self.project.source(source_id)
        if source_record.get("source_kind") == "medical":
            series_meta = source_record.get("metadata", {}).get("series")
            if isinstance(series_meta, dict):
                provenance["dicom_series"] = dict(series_meta)
                if series_meta.get("photometric_interpretation") == "MONOCHROME1":
                    provenance["measurement_basis"] = (
                        "dicom-monochrome1-gdcm-inverted-values-on-result-grid"
                    )
        if reference_records:
            provenance["references"] = reference_records
        if job_id is not None:
            provenance["job_id"] = job_id
        if exploration_context is not None:
            from .research_exploration import validate_exploration_receipt

            validate_exploration_receipt(exploration_context)
            if (
                exploration_context["source_id"] != source_id
                or exploration_context["source_sha256"] != self.project.source(source_id)["sha256"]
                or exploration_context["selection"] != selection
                or exploration_context["effective_recipe"] != recipe
                or exploration_context["runtime"] != provenance["runtime"]
            ):
                raise ValueError("Exploration receipt does not match the executed recipe")
            for name in ("image", "labels"):
                values = np.ascontiguousarray(arrays[name])
                digest = hashlib.sha256(
                    canonical_json(
                        {"dtype": values.dtype.str, "shape": list(values.shape)}
                    ).encode()
                )
                digest.update(values.tobytes())
                if (
                    digest.hexdigest()
                    != exploration_context["content_hashes"][f"{name}_array_sha256"]
                ):
                    raise ValueError("Exploration execution content changed before publication")
            if (
                hashlib.sha256(canonical_json(rows).encode()).hexdigest()
                != exploration_context["content_hashes"]["measurements_sha256"]
            ):
                raise ValueError("Exploration execution measurements changed before publication")
            provenance["exploration"] = exploration_context
        workflow_population = None
        if workflow_context is not None:
            from .research_workflow import _population, validate_result_population

            provenance["workflow"] = workflow_context
            validate_result_population(provenance)
            if preview:
                workflow_population = _population(rows, workflow_context["definition"], {})
        if preview:
            plane = processed[processed.shape[0] // 2] if processed.ndim == 3 else processed
            rgb, display = display_scalar(plane, working_bytes=recipe["working_bytes"])
            details = {}
            preview_count = len(rows)
            if validated.get("include_overlay"):
                preview_count = segment_record["count"]
                provenance["measurement_basis"] = "comparison-only-no-measurements"
            if seed_points is not None or validated.get("include_overlay"):
                from skimage.segmentation import find_boundaries

                # The original image and overlay share geometry and display mapping.
                # Avoid a second full-colour copy in the bounded preview cache.
                # An opaque grayscale source and transparent contour plane allow
                # comparison and blinking on exactly the same native pixel grid.
                image = _png(np.round(rgb[..., 0] * 255).astype(np.uint8))
                edges = find_boundaries(arrays["labels"], mode="inner")
                outlines = Image.fromarray(edges.astype(np.uint8))
                outlines.putpalette([0, 0, 0, 38, 215, 195])
                buf = io.BytesIO()
                outlines.save(buf, format="PNG", bits=1, transparency=0)
                details["label_image"] = "data:image/png;base64," + base64.b64encode(
                    buf.getvalue()
                ).decode("ascii")
                details["source_id"] = source_id
                details["source_sha256"] = self.project.source(source_id)["sha256"]
                if seed_points is not None:
                    details["seed_points"] = seed_points
            else:
                image = _png(np.round(rgb * 255).astype(np.uint8))
            if exploration_details:
                label_image = image
                if "labels" in arrays:
                    labels = arrays["labels"]
                    label_plane = labels[labels.shape[0] // 2] if labels.ndim == 3 else labels
                    tint = np.stack(
                        [
                            (label_plane * multiplier % 223 + 32) / 255
                            for multiplier in (67, 97, 137)
                        ],
                        axis=-1,
                    )
                    overlay = np.where((label_plane > 0)[..., None], 0.6 * rgb + 0.4 * tint, rgb)
                    label_image = _png(np.round(np.clip(overlay, 0, 1) * 255).astype(np.uint8))
                measures = np.array([row["measure"] for row in rows], dtype=np.float64)
                size_summary = {
                    "count": len(rows),
                    "measure_kind": "area" if processed.ndim == 2 else "volume",
                    "measure_unit": f"{geometry.unit}^{processed.ndim}",
                    "total": float(measures.sum()),
                    "mean": float(measures.mean()) if len(rows) else None,
                    "median": float(np.median(measures)) if len(rows) else None,
                    "min": float(measures.min()) if len(rows) else None,
                    "max": float(measures.max()) if len(rows) else None,
                    "border_object_count": sum(bool(row["touches_crop_border"]) for row in rows),
                }
                content_hashes = {}
                for name in ("image", "labels"):
                    if name in arrays:
                        values = np.ascontiguousarray(arrays[name])
                        digest = hashlib.sha256(
                            canonical_json(
                                {"dtype": values.dtype.str, "shape": list(values.shape)}
                            ).encode()
                        )
                        digest.update(values.tobytes())
                        content_hashes[f"{name}_array_sha256"] = digest.hexdigest()
                content_hashes["measurements_sha256"] = hashlib.sha256(
                    canonical_json(rows).encode()
                ).hexdigest()
                details = {
                    "label_image": label_image,
                    "size_summary": size_summary,
                    "content_hashes": content_hashes,
                }
            return {
                "preview": True,
                "image": image,
                **details,
                "display": display,
                "object_count": preview_count,
                "measurements": rows[:1000],
                "provenance": {k: v for k, v in provenance.items() if k != "measurements"},
                "adopted": False,
                **(
                    {"workflow_population": workflow_population}
                    if workflow_context is not None
                    else {}
                ),
            }
        result = self.project.save_result(
            source_id=source_id,
            kind="segmentation" if segment_record else "processed",
            arrays=arrays,
            provenance=provenance,
            job_id=job_id,
            publication_guard=publication_guard,
        )
        return {"result": result_summary(result), "measurements": rows[:1000]}

    def result_view(
        self, request: dict[str, Any], *, preview_edge: int | None = None
    ) -> dict[str, Any]:
        exact_keys(
            request,
            {
                "result_id",
                "axis",
                "index",
                "display",
                "labels",
                "label_field",
                "field",
                "revision_hash",
            },
            "result view",
        )
        result = self.project.result(request["result_id"])
        if result["kind"] == "care-planaria-restoration-3d":
            from .care_planaria_workbench import LAYERS

            return self._intensity_layer_view(request, result, LAYERS, "CARE", preview_edge)
        if result["kind"] == "embryo-boundary-probability-3d":
            from .embryo_workbench import LAYERS

            return self._intensity_layer_view(request, result, LAYERS, "Embryo", preview_edge)
        if result["kind"] == "specialist-histology-2d":
            from .histology_specialist import result_view

            return result_view(self.project, result, request, preview_edge=preview_edge)
        if result["kind"].startswith("specialist-") and (
            "labels" not in result["arrays"] or "field" in request
        ):
            return self._intensity_layer_view(
                request, result, result["provenance"]["intensity_layers"], "Model", preview_edge
            )
        if "field" in request or "revision_hash" in request:
            raise ValueError("Select a saved intensity result to switch layers")
        perinuclear = result.get("kind") == "perinuclear-enrichment"
        spatial = result.get("kind") == "spatial-distance-bands"
        tissue = "tissue_model" in result["provenance"]
        label_field = request.get(
            "label_field", "compartments" if tissue else "objects" if spatial else "nuclei"
        )
        fields = (
            {
                "objects": ("labels", "Retained object labels, including excluded objects"),
                "compartment": ("compartment_labels", "Declared analyzable tissue compartment"),
                "boundary": ("boundary_labels", "Declared boundary pixel centers"),
                "bands": (
                    "distance_bands",
                    "Sampled compartment distance bands; zero outside supplied bands",
                ),
            }
            if spatial
            else {
                "tissue_classes": (
                    "class_labels",
                    "Immutable original six-class PUMA prediction; class 4 is predicted epidermis",
                ),
                "compartments": (
                    "labels",
                    "Effective selected-compartment connected regions; "
                    "corrections do not alter original predictions",
                ),
            }
            if tissue
            else {
                "nuclei": ("labels", "original nucleus labels, including endpoint exclusions"),
                "rings": (
                    "ring_labels",
                    "unique perinuclear ring pixels; geometric proxy, not cytoplasm",
                ),
                "ambiguous": (
                    "ring_ambiguous",
                    "multiply claimed ring pixels discarded from every ring",
                ),
            }
        )
        if "label_field" in request and not (perinuclear or spatial or tissue):
            raise ValueError("Alternative label fields require a perinuclear or spatial result")
        if not isinstance(label_field, str) or label_field not in fields:
            raise ValueError(
                "Choose nuclei, rings or ambiguous perinuclear label fields"
                if perinuclear
                else "Choose one of the result's declared label fields"
            )
        if perinuclear or spatial or tissue:
            integer(request.get("index", 0), "label inspection plane index", 0, 0)
            if type(request.get("labels", True)) is not bool:
                raise ValueError("Label visibility must be an explicit boolean")
        label_array, label_basis = fields[label_field]
        if result.get("schema") == "loci.research-result/v2":
            raise ValueError("Use the bounded large-result viewport for this result")
        array = self.project.load_array(result["arrays"]["image"])
        geometry = geometry_from_dict(result["provenance"]["geometry"])
        axis = request.get("axis", "z")
        if axis not in {"z", "y", "x"}:
            raise ValueError("Plane axis must be z, y or x")
        axis_number = {"z": 0, "y": 1, "x": 2}[axis]
        if array.ndim == 2:
            if axis != "z":
                raise ValueError("A 2D result has only the XY plane")
            plane, index = array, 0
        else:
            index = integer(
                request.get("index", array.shape[axis_number] // 2),
                "plane index",
                0,
                array.shape[axis_number] - 1,
            )
            plane = np.take(array, index, axis=axis_number)
        # Reuse the saved allowance up to the separate array display ceiling.
        working_bytes = min(result_working_bytes(result), MAX_WORKING_BYTES)
        rgb, display = display_scalar(
            plane,
            request.get("display"),
            working_bytes=working_bytes,
        )
        label_image = None
        if request.get("labels", True) and label_array in result["arrays"]:
            labels = self.project.load_array(result["arrays"][label_array])
            label_plane = labels if labels.ndim == 2 else np.take(labels, index, axis=axis_number)
            # Original tissue classes are uint8; widen before palette arithmetic.
            palette_labels = label_plane.astype(np.uint32) if tissue else label_plane
            tint = np.stack(
                [(palette_labels * multiplier % 223 + 32) / 255 for multiplier in (67, 97, 137)],
                axis=-1,
            )
            if preview_edge is None:
                rgba = np.concatenate(
                    [
                        np.round(tint * 255).astype(np.uint8),
                        np.where(label_plane > 0, 150, 0).astype(np.uint8)[..., None],
                    ],
                    axis=-1,
                )
                label_image = _png(rgba)
            rgb = np.where((label_plane > 0)[..., None], 0.6 * rgb + 0.4 * tint, rgb)
        return {
            **(
                {
                    "label_field": label_field,
                    "label_field_basis": label_basis,
                }
                if perinuclear or spatial or tissue
                else {}
            ),
            **(
                {
                    "field": label_field if request.get("labels", True) else "epidermis_score",
                    "basis": label_basis
                    if request.get("labels", True)
                    else "Immutable original class-4 softmax score; "
                    "candidate model output, not calibrated confidence",
                }
                if tissue
                else {}
            ),
            **_result_image(np.round(np.clip(rgb, 0, 1) * 255).astype(np.uint8), preview_edge),
            "label_image": label_image,
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "axis": axis,
            "index": index,
            "shape": list(array.shape),
            "display": display,
            "geometry": geometry.to_dict(),
        }

    def _intensity_layer_view(self, request, result, layers, model_name, preview_edge):
        field = request.get("field", "image")
        if not isinstance(field, str) or field not in layers:
            raise ValueError(f"Choose a registered {model_name} intensity layer")
        if ("field" in request or "revision_hash" in request) and (
            request.get("revision_hash") != result["revision_hash"]
        ):
            raise ValueError(f"The selected {model_name} result revision changed")
        if request.get("axis", "z") != "z":
            raise ValueError(f"{model_name} intensity inspection uses native XY planes along Z")
        if "label_field" in request or type(request.get("labels", False)) is not bool:
            raise ValueError(f"{model_name} intensity inspection has no label fields")
        array = self.project.load_array(result["arrays"][field])
        original_rgb = field == "rgb" and result["kind"] == "specialist-maps-2d"
        plane_count = array.shape[0] if array.ndim == 3 and not original_rgb else 1
        index = integer(request.get("index", plane_count // 2), "plane index", 0, plane_count - 1)
        display_settings = request.get("display")
        estimate_auto = False
        # scSplit stores two signed estimates. A few outliers can hide almost all
        # detail under min/max. Keep both full arrays and explicit windows intact.
        if layers[field]["unit"] == "estimated component intensity" and display_settings is None:
            if array.shape != (512, 512):
                raise ValueError("Expected a native scSplit estimate plane")
            low, high = np.percentile(array.astype(np.float64), (0.5, 99.5))
            if high > low:
                display_settings = {"low": float(low), "high": float(high)}
                estimate_auto = True
        if (
            layers[field]["unit"] in {"probability", "unitless score", "normalized distance"}
            and display_settings is None
        ):
            display_settings = {"low": 0, "high": 1}
        if original_rgb:
            if display_settings is not None or array.dtype != np.uint8 or array.shape[-1] != 3:
                raise ValueError("The original RGB field uses its recorded uint8 samples.")
            pixels, display = array, None
        else:
            rgb, display = display_scalar(
                array[index] if array.ndim == 3 else array,
                display_settings,
                working_bytes=result_working_bytes(result),
            )
            if estimate_auto:
                display["auto_algorithm"] = "estimate-p0.5-p99.5"
            pixels = np.round(np.clip(rgb, 0, 1) * 255).astype(np.uint8)
        provenance = result["provenance"]
        selection = provenance["selection"]
        layer = layers[field]
        area = None
        if field == "image" and result["kind"] == "specialist-maps-2d":
            from .specialist_workbench import score_area

            area = score_area(self.project, result, image=array)
        return {
            **_result_image(pixels, preview_edge),
            **({"score_area": area} if area else {}),
            "label_image": None,
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "source_id": result["source_id"],
            "source_sha256": result["source_sha256"],
            "selection": selection,
            "series": provenance["series"],
            "geometry": provenance["geometry"],
            "axis": "z",
            "index": index,
            "native_z_index": selection["z"] + index,
            "origin_zyx": [selection["z"], selection["y"], selection["x"]],
            "shape": list(array.shape[:2] if original_rgb else array.shape),
            **({} if original_rgb else {"display": display}),
            "field": field,
            "basis": layer["role"],
            "unit": layer["unit"],
            "measured": layer["measured"],
        }

    def result_label_at(self, request: dict[str, Any]) -> dict[str, Any]:
        exact_keys(
            request,
            {"result_id", "revision_hash", "axis", "index", "u", "v"},
            "result label lookup",
        )
        if "result_id" not in request:
            raise ValueError("result_id is required")
        result = self.project.result(request["result_id"])
        if "revision_hash" in request and result["revision_hash"] != request["revision_hash"]:
            raise ValueError("Result revision mismatch")
        if "labels" not in result.get("arrays", {}):
            raise ValueError("Result does not contain a label array")

        if result.get("schema") == "loci.research-result/v2":
            from .research_large import pick

            return pick(self, request)
        file, digest, size, labels = self.project._open_array_artifact(result["arrays"]["labels"])
        axis = request.get("axis", "z")
        if axis not in {"z", "y", "x"}:
            raise ValueError("Plane axis must be z, y or x")
        axis_number = {"z": 0, "y": 1, "x": 2}[axis]

        if "u" not in request or "v" not in request:
            raise ValueError("u and v coordinates are required")
        try:
            u = int(round(float(request["u"])))
            v = int(round(float(request["v"])))
        except (ValueError, TypeError, OverflowError):
            raise ValueError("u and v must be numeric coordinates") from None

        if labels.ndim == 2:
            if axis != "z":
                raise ValueError("A 2D result has only the XY plane")
            index = 0
            if 0 <= v < labels.shape[0] and 0 <= u < labels.shape[1]:
                label_val = int(labels[v, u])
            else:
                label_val = 0
        elif labels.ndim == 3:
            index = integer(
                request.get("index", labels.shape[axis_number] // 2),
                "plane index",
                0,
                labels.shape[axis_number] - 1,
            )
            if axis_number == 0:
                in_bounds = (0 <= v < labels.shape[1]) and (0 <= u < labels.shape[2])
                label_val = int(labels[index, v, u]) if in_bounds else 0
            elif axis_number == 1:
                in_bounds = (0 <= v < labels.shape[0]) and (0 <= u < labels.shape[2])
                label_val = int(labels[v, index, u]) if in_bounds else 0
            else:
                in_bounds = (0 <= v < labels.shape[0]) and (0 <= u < labels.shape[1])
                label_val = int(labels[v, u, index]) if in_bounds else 0
        else:
            raise ValueError(f"Unsupported label array dimensions: {labels.ndim}")

        return {
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "label": label_val,
            "axis": axis,
            "index": index,
            "u": u,
            "v": v,
        }

    def execute(
        self,
        operation: str,
        request: dict[str, Any],
        *,
        job_id: str | None = None,
        publication_guard: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        if operation.startswith("training_"):
            from .research_training import execute as execute_training

            return execute_training(
                self, operation, request, job_id=job_id, guard=publication_guard
            )
        if operation == "tissue_model_profiles":
            from .research_tissue_integration import profiles

            exact_keys(request, set(), "tissue model profiles")
            return profiles()
        if operation in {"tissue_model_status", "tissue_model_preview", "tissue_model_run"}:
            from .research_tissue_integration import execute

            return execute(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "task_preview_get":
            from .research_task_preview import get_preview

            exact_keys(request, {"job_id"}, operation)
            return get_preview(self.project, request.get("job_id"), check=publication_guard)
        if operation == "scientific_data_export":
            from .research_data_export import execute_export_task

            return execute_export_task(
                self, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "intensity_export":
            from .research_intensity_export import execute

            return execute(self, request, job_id=job_id, publication_guard=publication_guard)
        if operation == "spatial_density_export":
            from .research_spatial_density import execute_export

            return execute_export(self, request, job_id=job_id, publication_guard=publication_guard)
        if operation.startswith("spatial_density_"):
            from .research_spatial_density import execute

            return execute(self.project, operation, request, check=publication_guard, job_id=job_id)
        if operation == "wound_closure_export":
            from .research_wound_closure import execute_export

            return execute_export(self, request, job_id=job_id, publication_guard=publication_guard)
        if operation.startswith("wound_closure_"):
            from .research_wound_closure import execute

            if operation == "wound_closure_save" and job_id is None:
                raise ValueError("Save wound reports through a durable native job")
            return execute(self.project, operation, request, check=publication_guard, job_id=job_id)
        if operation == "workflow_graph_runs":
            from .research_interchange import _reject_absolute_strings
            from .research_workflow_graph import RUN_SCHEMA, _run

            exact_keys(request, set(), operation)
            records = self.project.documents("workflow_run")
            if (
                len(records) > 1024
                or sum(len(canonical_json(record).encode()) for record in records) > 8 * 1024**2
            ):
                raise ValueError("Saved graph runs exceed the bounded listing budget")
            runs = [
                _run(self, record["id"])
                for record in records
                if record["data"].get("schema") == RUN_SCHEMA
            ]
            _reject_absolute_strings(runs, "Saved graph runs")
            return {"runs": runs}
        if operation.startswith("workflow_graph_"):
            from .research_workflow_graph import execute_workflow_graph

            # This dispatcher is the trusted local application boundary. Agent
            # calls use their separate adapter and reauthorize every native leaf.
            return execute_workflow_graph(
                self,
                operation,
                request,
                authorize=lambda *_: None,
                authorize_binding=lambda *_: None,
                approve_continuation=lambda _: True,
                publication_guard=publication_guard,
            )
        if operation.startswith("experiment_observations_"):
            from .experiment_observations import execute

            return execute(self.project, operation, request, check=publication_guard)
        if operation.startswith("intensity_"):
            from .research_intensity_reports import execute

            return execute(self.project, operation, request, check=publication_guard)
        if operation.startswith("sample_sheet_"):
            from . import research_sample_sheet

            if operation == "sample_sheet_source_design":
                exact_keys(request, {"study_id", "source_id", "source_sha256"}, operation)
                return research_sample_sheet.source_design(
                    self.project,
                    request.get("study_id"),
                    request.get("source_id"),
                    request.get("source_sha256"),
                )
            if operation == "sample_sheet_template":
                exact_keys(request, {"version"}, operation)
                version = request.get("version", 1)
                if type(version) is not int or version not in (1, 2):
                    raise ValueError("Unsupported sample sheet version")
                return research_sample_sheet.template(self.project, extended=version == 2)
            if operation == "sample_sheet_preview":
                exact_keys(request, {"csv_text"}, operation)
                return research_sample_sheet.preview(self.project, request.get("csv_text"))
            if operation == "sample_sheet_apply":
                exact_keys(request, {"preview"}, operation)
                return research_sample_sheet.apply(
                    self.project, request.get("preview"), publication_guard=publication_guard
                )
            raise ValueError("Unknown sample sheet operation")
        if operation == "organoid_positions_preview":
            from .organoid_positions_workbench import preview

            return preview(self, request, job_id, publication_guard)
        if operation == "spotiflow3d_run":
            from .spotiflow3d_workbench import execute

            return execute(self, request, job_id, publication_guard)
        if operation == "spotiflow_preview":
            from .spotiflow_inference_workbench import preview

            return preview(self, request, job_id, publication_guard)
        if operation == "tapenade_preview":
            from . import tapenade_workbench

            return tapenade_workbench.run(self, request, job_id, publication_guard, preview=True)
        if operation == "tapenade_segment":
            from . import tapenade_workbench

            return tapenade_workbench.run(self, request, job_id, publication_guard)
        if operation in {"embryo_boundary_preview", "embryo_boundary_predict"}:
            from . import embryo_workbench

            return embryo_workbench.run(
                self,
                request,
                job_id,
                publication_guard,
                preview=operation == "embryo_boundary_preview",
            )
        if operation == "microsam_preview":
            from . import microsam_workbench

            return microsam_workbench.run(self, request, job_id, publication_guard, preview=True)
        if operation == "microsam_segment":
            from . import microsam_workbench

            return microsam_workbench.run(self, request, job_id, publication_guard)
        if operation in {"care_planaria_preview", "care_planaria_restore"}:
            from . import care_planaria_workbench

            return care_planaria_workbench.run(
                self,
                request,
                job_id,
                publication_guard,
                preview=operation == "care_planaria_preview",
            )
        if operation == "plantseg_preview":
            from . import plantseg_workbench

            return plantseg_workbench.run(self, request, job_id, publication_guard, preview=True)
        if operation == "plantseg_segment":
            from . import plantseg_workbench

            return plantseg_workbench.run(self, request, job_id, publication_guard)
        if operation == "specialist_predict":
            from .specialist_workbench import execute

            return execute(self, request, job_id, publication_guard)
        if operation == "cell_painting_profile":
            from .cell_painting import profile_cells

            return profile_cells(self, request, check=publication_guard)
        if operation == "nimbus_score":
            from .nimbus_score import score_marker

            return score_marker(self, request, check=publication_guard)
        if operation == "trackastra_compare":
            from .specialist_workbench import compare_links

            return compare_links(self, request, check=publication_guard)
        if operation in {"livecell_preview", "livecell_segment"}:
            from .livecell_workbench import execute

            return execute(self, operation, request, job_id, publication_guard)
        if operation == "instanseg_preview":
            from . import instanseg_workbench

            return instanseg_workbench.run(self, request, job_id, publication_guard, preview=True)
        if operation == "instanseg_segment":
            from . import instanseg_workbench

            return instanseg_workbench.run(self, request, job_id, publication_guard)
        if operation == "stardist2d_preview":
            from . import stardist2d_workbench

            return stardist2d_workbench.preview(self, request, job_id, publication_guard)
        if operation == "stardist2d_segment":
            from . import stardist2d_workbench

            return stardist2d_workbench.run(self, request, job_id, publication_guard)
        if operation == "labels_import":
            from .research_labels_import import import_labels

            return import_labels(self, request, job_id=job_id, publication_guard=publication_guard)
        if operation.startswith("large_"):
            from .research_large import execute_large

            return execute_large(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "action_guide":
            from .research_action_registry import action_guide

            exact_keys(request, {"operation"}, operation)
            return action_guide(request.get("operation"))
        # Pixel display services retain their own bounded disclosure surface.
        if operation == "describe_result":
            from .research_result_context import describe_result

            return describe_result(self, request)
        if operation == "verify_source":
            exact_keys(request, {"source_id"}, operation)
            source = self.project.source(checked_id(request.get("source_id")), verify=True)
            return {"source_id": source["id"], "source_sha256": source["sha256"]}
        if operation == "stack_spots_outline":
            from .research_spot_counts import outline

            return outline(self, request)
        if operation == "stack_spots_count":
            from .research_spot_counts import count

            return count(self, request, check=publication_guard)
        if operation == "stack_spots_compare":
            from .research_spot_comparison import compare

            return compare(self, request, check=publication_guard)
        if operation == "viewer_stack_profile":
            from .research_stack_spots import axial_profile

            return axial_profile(self, request)
        if operation in {"viewer_defaults", "viewer_tile", "viewer_volume", "viewer_histogram"}:
            source_id = checked_id(request.get("source_id"))
            if operation == "viewer_volume":
                from .viewer_volume import build_medical_volume_payload, build_volume_payload

                exact_keys(
                    request,
                    {
                        "source_id",
                        "t",
                        "channel_indices",
                        "target_long_axis",
                        "focus_region_xyzxyz",
                        "max_decoded_bytes",
                        "_binary_transport",
                    },
                    operation,
                )
                binary_transport = request.get("_binary_transport", False)
                if not isinstance(binary_transport, bool):
                    raise ValueError("_binary_transport must be boolean")
                source = self.project.source(source_id)
                shared = {
                    "source_id": source_id,
                    "target_long_axis": request.get("target_long_axis", 128),
                    "max_decoded_bytes": request.get("max_decoded_bytes", 128 * 1024**2),
                    "focus_region_xyzxyz": request.get("focus_region_xyzxyz"),
                    "binary_output": binary_transport,
                }
                if source.get("source_kind") == "medical":
                    if request.get("t", 0) != 0 or request.get("channel_indices", [0]) != [0]:
                        raise ValueError(
                            "This medical source contains one scalar channel and time point"
                        )
                    return build_medical_volume_payload(
                        source["private_medical_selection"],
                        expected_source_identity="sha256:" + source["sha256"],
                        **shared,
                    )
                return build_volume_payload(
                    self._session(source_id),
                    t=request.get("t", 0),
                    channel_indices=request.get("channel_indices"),
                    **shared,
                )
            from .viewer_image import viewer_defaults, viewer_histogram, viewer_tile

            session = self._session(source_id)
            if operation == "viewer_defaults":
                return viewer_defaults(session, request)
            if operation == "viewer_histogram":
                return viewer_histogram(session, request)
            self.project._check_layout()
            return viewer_tile(
                session,
                request,
                cache_root=self.project.root,
                embedded_icc=session.display_icc() if hasattr(session, "display_icc") else None,
            )
        if operation in {"source_view", "save_source_view"}:
            from .source_view_state import execute_view_state

            return execute_view_state(self, operation, request)
        if operation == "save_volume_view" or (
            operation == "volume_view"
            and isinstance(request, dict)
            and set(request) == {"source_id"}
        ):
            from .volume_view_state import execute_volume_view

            return execute_volume_view(self, operation, request)
        if operation in {
            "volume_region_list",
            "volume_sphere_list",
            "volume_sphere_inspect",
            "volume_sphere_save",
            "volume_region_inspect",
            "volume_region_save",
        }:
            from .volume_regions import execute

            return execute(self, operation, request, publication_guard)
        if operation in {"volume_contacts", "volume_relabel_preview", "volume_relabel"}:
            from .volume_contacts import execute

            return execute(self, operation, request, publication_guard)
        if operation == "volume_labels":
            from .volume_labels import volume_labels

            return volume_labels(self, request)
        if operation in {
            "volume_view_presence",
            "volume_view_requests",
            "volume_view_request_apply",
            "volume_view_request_complete",
            "volume_view_request_fail",
        }:
            from .volume_view_mailbox import execute_native

            return execute_native(self, operation, request)
        if operation in {"source_annotations", "annotate_source"}:
            from .source_annotations import execute_annotations

            return execute_annotations(self, operation, request)
        if operation not in OPERATION_CATALOG or not isinstance(request, dict):
            raise ValueError("Unknown or invalid workbench operation")
        if operation.startswith("workflow_"):
            from .research_workflow import execute_workflow

            return execute_workflow(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "roi_import":
            from .research_annotation_import import import_annotations

            return import_annotations(
                self, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "spatial_distance_run":
            from .research_spatial import execute_spatial

            return execute_spatial(
                self, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation in {
            "annotation_evaluation_run",
            "annotation_reference_run",
            "annotation_evaluation_get",
            "annotation_reference_candidates",
        }:
            from .research_annotation_evaluation import (
                execute_annotation_evaluation,
                execute_annotation_reference,
                reference_candidates,
                report_get,
            )

            if operation == "annotation_reference_candidates":
                return reference_candidates(self, request)
            if operation == "annotation_evaluation_get":
                return report_get(self, request)
            function = (
                execute_annotation_evaluation
                if operation == "annotation_evaluation_run"
                else execute_annotation_reference
            )
            return function(self, request, job_id=job_id, publication_guard=publication_guard)
        if operation in {
            "method_list",
            "method_get",
            "method_preflight",
            "method_run",
            "method_result",
            "method_query",
            "method_runtime",
        }:
            from .research_methods import execute

            return execute(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "morphometrics_run":
            from .research_morphometrics import execute_morphometrics

            return execute_morphometrics(
                self, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "perinuclear_run":
            from .research_perinuclear import execute_perinuclear

            return execute_perinuclear(
                self, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation in {"puncta_preview", "puncta_run", "associate_results", "colocalisation_run"}:
            from .research_quantification import execute_quantification

            return execute_quantification(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation in {"field_assay_preview", "field_assay_run"}:
            from .research_field_assay import execute_field_assay

            return execute_field_assay(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "batch_channel_colors":
            from .source_view_state import execute_batch_channel_colors

            return execute_batch_channel_colors(self, request)
        if operation == "surface_view":
            from .research_surface import execute_surface

            return execute_surface(self, request)
        if operation.startswith("remote_"):
            from .research_remote import execute_remote

            return execute_remote(self, operation.removeprefix("remote_"), request)
        if operation == "channel_metadata":
            exact_keys(request, {"source_id"}, operation)
            return self.channel_metadata(request["source_id"])
        if operation == "channels":
            from .research_channels import save_channels

            return save_channels(self.project, request)
        if operation == "inspect":
            exact_keys(request, {"source_id"}, "inspect")
            return self.inspect(request["source_id"])
        if operation in {"registration_preview", "registration_run", "resample_grid"}:
            from .research_registration import execute_registration

            return execute_registration(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation in {"track_results", "tracking_result", "correct_tracks"}:
            from .research_temporal import execute_temporal

            return execute_temporal(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation in {
            "correction_info",
            "correct_result",
            "remeasure_labels",
            "roi_add",
            "select_result",
        }:
            from .research_editing import execute_edit

            return execute_edit(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation in {"model_list", "model_preview", "model_run"}:
            from .research_models import execute_model

            return execute_model(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "classical_run":
            from .research_adaptive import execute_adaptive

            return execute_adaptive(
                self, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation in {
            "cellpose_model_status",
            "cellpose_preflight",
            "cellpose_preview",
            "cellpose_adopt",
            "cellpose_run",
        }:
            from .research_cellpose import execute_cellpose_operation

            return execute_cellpose_operation(
                self,
                operation,
                request,
                job_id=job_id,
                publication_guard=publication_guard,
            )
        if operation in {"tissue_preview", "tissue_run"}:
            from .research_histology import execute_tissue

            return execute_tissue(
                self,
                request,
                preview=operation == "tissue_preview",
                job_id=job_id,
                publication_guard=publication_guard,
            )
        if operation in {"histology_preview", "histology_run"}:
            return self.histology(
                request,
                preview=operation == "histology_preview",
                job_id=job_id,
                publication_guard=publication_guard,
            )
        if operation == "view":
            return self.view(request)
        if operation == "volume_view":
            return self.volume_view(request)
        if operation == "recipe_preflight":
            return self.recipe_preflight(request)
        if operation == "validate_recipe":
            return self.validate_recipe(request)
        if operation in {"preview_recipe", "run_recipe"}:
            return self.run_recipe(
                request,
                preview=operation == "preview_recipe",
                job_id=job_id,
                publication_guard=publication_guard,
            )
        if operation == "result_view":
            return self.result_view(request)
        if operation == "result_label_at":
            return self.result_label_at(request)
        if operation == "study_summary":
            from .study_analysis import summarize_measurements

            exact_keys(request, {"result_ids", "value", "purpose"}, "study summary")
            purpose = request.get("purpose", "reviewed")
            if purpose not in ("reviewed", "provisional"):
                raise ValueError("Choose reviewed or provisional as the study summary purpose")
            value = request.get("value", "measure")
            if value != "measure":
                raise ValueError("Study summary supports only the calibrated measure metric")
            records, _ = _study_measurement_records(
                self.project,
                request.get("result_ids"),
                "study summary",
                provisional=purpose == "provisional",
            )
            # Only explicit purposes add per-image rows to the response. Leave
            # the shape of existing reviewed callers and saved comparisons intact.
            if "purpose" in request:
                for row in records:
                    row["method"] = row["producer_identity"]
            return summarize_measurements(records, value=value, purpose=request.get("purpose"))
        if operation == "study_correction_effect":
            from .research_correction_effect import execute_effect

            return execute_effect(self, request, publication_guard)
        if operation == "study_compare":
            from .study_analysis import compare_runs, summarize_measurements

            exact_keys(
                request,
                {"left_result_ids", "right_result_ids", "value"},
                "study run comparison",
            )
            value = request.get("value", "measure")
            if value != "measure":
                raise ValueError("Study run comparison supports only the calibrated measure metric")
            left_records, left_bindings = _study_measurement_records(
                self.project, request.get("left_result_ids"), "left-run"
            )
            right_records, right_bindings = _study_measurement_records(
                self.project, request.get("right_result_ids"), "right-run"
            )
            left_ids = {record["result_id"] for record in left_records}
            right_ids = {record["result_id"] for record in right_records}
            if left_ids & right_ids:
                raise ValueError("Run comparison groups must use distinct result revisions")
            if {record["source_id"] for record in left_records} != {
                record["source_id"] for record in right_records
            }:
                raise ValueError("Run comparison requires the same exact source set")
            left_scopes = {binding["source_id"]: binding["scope"] for binding in left_bindings}
            right_scopes = {binding["source_id"]: binding["scope"] for binding in right_bindings}
            if left_scopes != right_scopes:
                raise ValueError(
                    "Run comparison requires the same exact per-source selection and geometry"
                )
            # Keep the v1 serialized recipe hashes for reproducible comparisons.
            # The additional check also binds the segmentation input and non-recipe models.
            if (
                len(
                    {
                        r["producer_identity"]
                        for r in left_records + right_records
                        if not r["excluded"]
                    }
                )
                > 1
            ):
                raise ValueError("Incompatible methods or input channels cannot be pooled")
            comparison = compare_runs(left_records, right_records, value=value)
            left_summary = summarize_measurements(left_records, value=value)
            right_summary = summarize_measurements(right_records, value=value)
            receipt = {
                "schema": "loci.study-run-comparison/v1",
                "value": comparison["value"],
                "unit": comparison["unit"],
                "method": left_summary["method"],
                "run_scope": left_summary["run_scope"],
                "independent_n_basis": left_summary["independent_n_basis"],
                "left": {
                    "bindings": left_bindings,
                    "summaries": left_summary["summaries"],
                    "replicates": left_summary["replicates"],
                    "record_audit": left_summary["record_audit"],
                },
                "right": {
                    "bindings": right_bindings,
                    "summaries": right_summary["summaries"],
                    "replicates": right_summary["replicates"],
                    "record_audit": right_summary["record_audit"],
                },
                "comparisons": comparison["comparisons"],
                "p_values": comparison["p_values"],
                "interpretation": comparison["interpretation"],
            }
            receipt["receipt_sha256"] = hashlib.sha256(canonical_json(receipt).encode()).hexdigest()
            stored_request = {
                "left_result_ids": request["left_result_ids"],
                "right_result_ids": request["right_result_ids"],
                "value": value,
            }
            comparison_id = receipt["receipt_sha256"][:32]
            stored_data = {
                "request": stored_request,
                "receipt": receipt,
            }
            existing = next(
                (
                    document
                    for document in self.project.documents("comparison")
                    if document["id"] == comparison_id
                ),
                None,
            )
            if existing is None:
                document = self.project.put_document(
                    "comparison", comparison_id, stored_data, expected_revision=0
                )
            else:
                if existing["data"] != stored_data:
                    raise ValueError("Stored study comparison identity is inconsistent")
                document = existing
            return {
                **receipt,
                "comparison_document": {
                    "id": document["id"],
                    "revision": document["revision"],
                },
            }
        if operation == "population_locate":
            from .research_population import population_locate

            return population_locate(self.project, request)
        if operation.startswith("population_group_") or operation in {
            "population_gate_evaluate",
            "population_gate_export",
            "population_gate_apply",
        }:
            from .research_groups import dispatch_group

            return dispatch_group(
                self.project, operation, request, publication_guard=publication_guard
            )
        if operation in {
            "exploration_preview",
            "exploration_compare",
            "exploration_run",
            "exploration_list",
            "exploration_get",
        }:
            from .research_exploration import dispatch_exploration

            return dispatch_exploration(
                self, operation, request, job_id=job_id, publication_guard=publication_guard
            )
        if operation == "population_query":
            from .research_population import population_query

            return population_query(self.project, request)
        if operation == "review_history":
            from .research_review import review_sha256

            exact_keys(request, {"result_id", "offset", "limit"}, "review history")
            result = self.project.result(request["result_id"])
            offset = integer(request.get("offset", 0), "review offset", 0, 10_000)
            limit = integer(request.get("limit", 100), "review limit", 1, 100)
            events = self.project.review_history(result["id"])
            return {
                "result_id": result["id"],
                "revision_hash": result["revision_hash"],
                "events": events[offset : offset + limit],
                "current_review_sha256": review_sha256(events[-1] if events else None),
                "total_events": len(events),
                "next_offset": offset + limit if offset + limit < len(events) else None,
            }
        if operation == "result":
            exact_keys(request, {"result_id", "offset", "limit", "locate_label"}, "result")
            result = self.project.result(request["result_id"])
            offset = integer(request.get("offset", 0), "table offset", 0, 1_000_000)
            limit = integer(request.get("limit", 200), "table limit", 1, 1000)
            locate_label = request.get("locate_label")
            if locate_label is not None:
                locate_label = integer(locate_label, "locate_label", 1, 0xFFFFFFFF)
            located_index = None
            if result.get("schema") == "loci.research-result/v2":
                from .research_tiled_store import object_rows

                rows = object_rows(self.project, result["object_table"], offset=offset, limit=limit)
                total = result["object_count"]
            else:
                all_rows = result["provenance"].get("measurements", [])
                total = len(all_rows)
                if locate_label is not None:
                    pos = next(
                        (i for i, row in enumerate(all_rows) if row.get("label") == locate_label),
                        None,
                    )
                    if pos is not None:
                        offset = (pos // limit) * limit
                        located_index = pos - offset
                rows = all_rows[offset : offset + limit]
            reply = {
                "result": result_summary(result, self.project.review_state(result["id"])),
                "measurements": rows,
                "total_rows": total,
                "provenance": {
                    k: v for k, v in result["provenance"].items() if k != "measurements"
                },
            }
            if result["kind"] == "specialist-maps-2d":
                from .specialist_workbench import score_area

                if area := score_area(self.project, result):
                    reply["result"]["score_area"] = area
            if locate_label is not None:
                reply["offset"] = offset
                reply["located_index"] = located_index
            return reply
        if operation in {"sample", "display", "recipe"}:
            exact_keys(request, {"id", "data", "expected_revision", "source_id"}, operation)
            data = request.get("data")
            if operation == "sample":
                source = self.project.source(request["id"])
                data = validate_sample_metadata(data).to_dict()
                if data["study"] != self.project.meta["title"]:
                    raise ValueError("Sample study title must match the open study")
                del source
            elif operation == "recipe":
                exact_keys(data, {"name", "recipe", "selection"}, "saved recipe")
                checked_text(data.get("name"), "Recipe name")
                validation = self.validate_recipe(
                    {
                        "source_id": request["source_id"],
                        "selection": data.get("selection"),
                        "recipe": data["recipe"],
                    },
                    template=data.get("selection") is None,
                )
                require_reusable_recipe(validation["recipe"])
                data = {
                    **data,
                    "recipe": validation["recipe"],
                    "recipe_sha256": validation["recipe_sha256"],
                }
            elif operation == "display":
                self.project.source(request["id"])
                exact_keys(data, {"channels", "selection"}, "saved display")
                self.view({"source_id": request["id"], **data})
            return self.project.put_document(
                operation,
                request["id"],
                data,
                expected_revision=request.get("expected_revision", 0),
            )
        if operation == "colocalisation":
            exact_keys(
                request,
                {
                    "source_id",
                    "selection",
                    "first_channel",
                    "second_channel",
                    "threshold_first",
                    "threshold_second",
                    "control",
                },
                "colocalisation",
            )
            checked_text(request.get("control"), "Colocalisation control/assumptions", 2048)
            first, geometry, selection = self.load_scalar(
                request["source_id"],
                {**request.get("selection", {}), "c": request["first_channel"]},
            )
            second, _, _ = self.load_scalar(
                request["source_id"], {**selection, "c": request["second_channel"]}
            )
            return {
                **colocalisation(
                    first,
                    second,
                    threshold_first=request["threshold_first"],
                    threshold_second=request["threshold_second"],
                ),
                "control": request["control"],
                "geometry": geometry.to_dict(),
                "selection": selection,
            }
        raise ValueError("Operation has no executor")
