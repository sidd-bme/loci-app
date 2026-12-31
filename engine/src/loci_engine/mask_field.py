"""Verified original fields and registered 2D instance masks for per-object image models."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from functools import lru_cache
from typing import TYPE_CHECKING

import numpy as np

from . import research_result_extensions as extensions
from .experiment_intensity import _validate_source_channels
from .producer_capabilities import (
    can_remeasure_scalar_result,
    channel_entries_by_index,
    measurement_channel_metadata,
    uses_source_channel_key,
    validate_producer_recipe,
)
from .quantitative import (
    DEFAULT_WORKING_BYTES,
    apply_marker_gates,
    integer,
    measure_objects,
    measurement_channels,
    processing_step_provenance,
)
from .research_correction_effect import _correction
from .research_project import MAX_JSON_BYTES, SHA_PATTERN, canonical_json, checked_id
from .research_review import review_sha256
from .research_spot_counts import _imported

if TYPE_CHECKING:
    from .workbench import Workbench

_ROOTS = {"segmentation", "external-labels", "adaptive-segmentation", "cellpose-segmentation"}
# Never treat a nucleus-only mask or an untyped detection as a whole cell.
_CELLS = {"microsam-box-2d", "instanseg-cells-2d", "livecell-cells-2d"}
_NUCLEI = {"microsam-box-2d", "instanseg-nuclei-2d", "stardist-nuclei-2d"}
_EXTENSIONS = _CELLS | _NUCLEI
_EDITS = {"corrected-labels": "correction", "remeasured-labels": "remeasurement"}


def _revisions(project, identity, revision, grants, check, *, nuclei):
    """Resolve only authorized envelopes, including any paired layer, before reading pixels."""
    records, reviews = {}, {}
    size = 0

    def read(key, expected=None):
        nonlocal size
        check()
        checked_id(key)
        if grants is not None:
            granted = grants.get(key)
            if (
                not isinstance(granted, str)
                or not SHA_PATTERN.fullmatch(granted)
                or (expected is not None and granted != expected)
            ):
                raise PermissionError("A required mask revision is outside the grant.")
            expected = granted
        if key in records or len(records) >= 64:
            raise ValueError("The mask history is cyclic or too long.")
        record = project._result_envelope(key)
        if expected is not None and record["revision_hash"] != expected:
            raise ValueError("Choose the exact saved mask revision.")
        size += len(canonical_json(record).encode())
        if (
            size > MAX_JSON_BYTES
            or not can_remeasure_scalar_result(record)
            or not isinstance(record["provenance"].get("measurements"), list)
        ):
            raise ValueError("Choose a bounded, saved scalar instance segmentation.")
        history = project._bound_review_history(key, record["revision_hash"])
        review = history[-1] if history else None
        if review and review["disposition"] == "excluded":
            raise ValueError("An excluded mask revision cannot be scored.")
        records[key] = record
        reviews[key] = review_sha256(review)
        return record

    item = read(identity, revision)
    chain = [item]
    while item["kind"] in _EDITS:
        link = item["provenance"].get(_EDITS[item["kind"]])
        if (
            not isinstance(link, dict)
            or link.get("parent_id") != item["parent_id"]
            or not isinstance(link.get("parent_revision_hash"), str)
        ):
            raise ValueError("The mask edit lacks its exact parent revision.")
        parent = read(item["parent_id"], link["parent_revision_hash"])
        # Edits replace their own receipt and measurements, never the producing context.
        changed = {"measurements", "job_id", _EDITS[item["kind"]]}
        if item["kind"] == "remeasured-labels":
            changed.add("measurement_channels")
        else:
            changed.update({"microsam_mask_status", "livecell_mask_status"})
        before = {k: v for k, v in parent["provenance"].items() if k not in changed}
        after = {k: v for k, v in item["provenance"].items() if k not in changed}
        if canonical_json(before) != canonical_json(after):
            raise ValueError("A saved edit changed the original segmentation context.")
        chain.append(parent)
        item = parent
    if (
        item["parent_id"] is not None
        or item["kind"] not in _ROOTS | (_NUCLEI if nuclei else _CELLS)
        or {"correction", "remeasurement"} & item["provenance"].keys()
    ):
        what = "nuclear" if nuclei else "whole-cell"
        raise ValueError(f"Choose native {what} masks or their saved label edits.")
    if item["kind"] in {"instanseg-cells-2d", "instanseg-nuclei-2d"}:
        pair = item["provenance"].get("instanseg_pair")
        if (
            not isinstance(pair, dict)
            or set(pair) != {"cells", "nuclei"}
            or item["id"] != pair["nuclei" if nuclei else "cells"]
        ):
            raise ValueError("An exact InstanSeg pair is required.")
        read(pair["cells" if nuclei else "nuclei"])
    if any(
        r["source_id"] != item["source_id"] or r["source_sha256"] != item["source_sha256"]
        for r in records.values()
    ):
        raise ValueError("A saved mask dependency changed source.")
    return chain[::-1], records, reviews


def _source(w, result, check):
    source_id = checked_id(result["source_id"])
    source = w.project.source(source_id)
    if (
        source["id"] != source_id
        or source["sha256"] != result["source_sha256"]
        or source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or source != w.project.source(source_id, verify=True, check=check)
    ):
        raise ValueError("Select the original registered native source.")
    session = w._session(source_id, check=check)
    meta = session.metadata
    dims = meta.dimensions
    if (
        meta.sha256 != source["sha256"]
        or canonical_json(asdict(meta)) != canonical_json(source["metadata"])
        or (meta.series_count, dims.t, dims.z, dims.s) != (1, 1, 1, 1)
        or meta.sample_semantics != "none"
        or meta.palette is not None
    ):
        raise ValueError("Choose one original scalar field with a single time and Z plane.")
    p = result["provenance"]
    c = integer(p["selection"]["c"], "Mask channel", 0, dims.c - 1)
    selection = dict(t=0, c=c, z=0, level=0, x=0, y=0, width=dims.x, height=dims.y)
    geometry = session.geometry(selection, False)
    if (
        canonical_json(p["selection"]) != canonical_json(selection)
        or canonical_json(p["geometry"]) != canonical_json(geometry.to_dict())
        or geometry.axes != "YX"
    ):
        raise ValueError("The mask must cover the complete level-zero native YX grid.")
    return source, selection, geometry


def _producer(record, arrays, plane, geometry):
    """Check the original mask's own pixel/recipe receipts, before any label edits."""
    p, kind = record["provenance"], record["kind"]
    image, labels = arrays["image"], arrays["labels"]
    c = p["selection"]["c"]
    native = plane(c)
    validate_producer_recipe(p)
    if ("external_labels" in p) != (kind == "external-labels") or ("recipe" in p) != (
        kind == "segmentation"
    ):
        raise ValueError("Mask type and producing receipt disagree.")
    if kind in _EXTENSIONS:
        if "input_planes" in arrays:
            for index, values in zip(
                p["measurement_channels"], arrays["input_planes"], strict=True
            ):
                if not np.array_equal(values, plane(index)):
                    raise ValueError("The saved model inputs differ from the native channels.")
    elif kind == "external-labels":
        _imported(record, labels)
        external = p["external_labels"]
        if (
            image.dtype != native.dtype
            or external.get("object_count") != len(p["measurements"])
            or not isinstance(external.get("file_sha256"), str)
            or not SHA_PATTERN.fullmatch(external["file_sha256"])
            or p["measurement_channels"] != [c]
        ):
            raise ValueError("The imported mask receipt differs from its measurements.")
        if "handoff" in external:
            from .research_usam_handoff import validate_historical_return

            validate_historical_return(record, external)
    elif kind == "segmentation":
        recipe = p.get("recipe")
        if (
            not isinstance(recipe, dict)
            or set(recipe)
            != {"steps", "segmentation", "measurement_channels", "gates", "working_bytes"}
            or not isinstance(recipe["segmentation"], dict)
            or p["segmentation"]["count"] != len(p["measurements"])
            or "measurement_channels" in p
            or image.dtype != np.float64
        ):
            raise ValueError("Choose a scalar segmentation recipe without reference images.")
        steps = [processing_step_provenance(step, geometry) for step in recipe["steps"]]
        if canonical_json(steps) != canonical_json(p["processing"]):
            raise ValueError("Saved processing differs from the segmentation recipe.")
        if steps:
            return  # Only the original channel, never the processed image, is scored.
    else:
        accepted = p.get("accepted_request")
        if (
            not isinstance(accepted, dict)
            or accepted["source_id"] != record["source_id"]
            or canonical_json(accepted["selection"]) != canonical_json(p["selection"])
            or accepted["input_mapping"] != {"mode": "source-channel", "channel": c}
            or accepted["measurement_channels"] != p["measurement_channels"]
            or p["segmentation"]["count"] != len(p["measurements"])
        ):
            raise ValueError("The segmentation request differs from the saved native field.")
        if "cellpose_preview" in p:
            from .research_cellpose import _array_sha256

            receipt = p["cellpose_preview"]
            if (
                receipt["input_sha256"] != _array_sha256(native)
                or receipt["labels_sha256"] != _array_sha256(labels)
                or receipt["normalized_sha256"] != _array_sha256(image)
            ):
                raise ValueError("The saved pixels differ from the adopted Cellpose preview.")
        return  # These producers retain a normalized display plane.
    if not np.array_equal(native, image):
        raise ValueError("The saved mask image differs from the original acquisition.")


def _measurements(record, labels, geometry, plane, source):
    p = record["provenance"]
    metadata = measurement_channel_metadata(p)
    _validate_source_channels(metadata, source)
    entries = channel_entries_by_index(metadata)
    recipe = p.get("recipe", {})
    indices = measurement_channels(
        p.get("measurement_channels", recipe.get("measurement_channels")),
        source["metadata"]["dimensions"]["c"],
    )
    if not {p["selection"]["c"], *indices} <= entries.keys():
        raise ValueError("Missing saved channel declarations.")
    indexed = uses_source_channel_key(p)
    channels = {
        (f"source_channel_{i}" if indexed else f"{i + 1}: {entries[i]['name']}"): plane(i)
        for i in indices
    }
    if record["kind"] == "cellpose-segmentation" and "cellpose_preview" in p:
        from .research_cellpose import _array_sha256

        hashes = {name: _array_sha256(values) for name, values in channels.items()}
        if hashes != p["cellpose_preview"]["raw_channel_sha256s"]:
            raise ValueError("The Cellpose measurement channel hashes changed.")
    rows = measure_objects(labels, geometry, channels)
    if recipe or record["kind"] in _EDITS:
        rows = apply_marker_gates(rows, recipe.get("gates", []))
    if canonical_json(rows) != canonical_json(p["measurements"]):
        raise ValueError("Saved measurements do not reproduce from the native mask and pixels.")


def _inputs(w, chain, records, source, selection, geometry, channels, check):
    shape = [selection["height"], selection["width"]]
    meta = source["metadata"]
    # OME positions are separate from Loci's pixel grid. Retain unknown-unit
    # coordinates too, so two different offsets cannot both collapse to None.
    positions = {
        p["c"]: [
            um if um is not None else (value, unit)
            for um, value, unit in zip(
                p["position_micrometres_xyz"], p["position_xyz"], p["units_xyz"], strict=True
            )
        ]
        for p in meta["plane_positions"]
    }

    @lru_cache(maxsize=5)
    def plane(index):
        if positions.get(index) != positions.get(selection["c"]):
            raise ValueError("The selected planes have inconsistent native stage positions.")
        requested = {**selection, "c": index}
        raw, grid, actual = w.load_scalar(source["id"], requested, strict=True, check=check)
        if (
            actual != requested
            or grid != geometry
            or list(raw.shape) != shape
            or raw.dtype != np.dtype(meta["channel_dtypes"][index])
        ):
            raise ValueError("The raw channel does not share the registered mask grid.")
        return raw

    for record in records.values():
        check()
        p = record["provenance"]
        arrays = record["arrays"]
        if (
            canonical_json(p["selection"]) != canonical_json(selection)
            or canonical_json(p["geometry"]) != canonical_json(geometry.to_dict())
            or p.get("measurement_basis") != "raw-selected-channel-values-on-result-grid"
            or p.get("series", 0) != 0
            or {"references", "channel_mapping", "input_transform", "source_derivation"} & p.keys()
            or arrays["labels"]["shape"] != shape
            or arrays["image"]["shape"] != shape
            or (record["kind"] in _ROOTS and set(arrays) != {"image", "labels"})
            or sum(d["bytes"] for d in arrays.values()) > DEFAULT_WORKING_BYTES
        ):
            raise ValueError("Each saved mask must retain the same native scalar field and grid.")
        extensions.validate_crossrefs(record, {source["id"]: source}, records)

    planes = tuple(plane(i) for i in channels)
    for raw in planes:
        if (
            raw.dtype.name not in {"uint8", "uint16", "float32"}
            or not 0 <= raw.min() < raw.max() < np.inf
        ):
            raise ValueError(
                "Choose finite, nonnegative, varying uint8, uint16 or float32 channels."
            )
    root = chain[0]
    originals = {name: w.project.load_array(d) for name, d in root["arrays"].items()}
    labels = originals["labels"]
    _producer(root, originals, plane, geometry)
    for item in records.values():
        if item["kind"] in _EXTENSIONS:
            retained = originals
            if item is not root:
                retained = {
                    **originals,
                    "labels": originals["paired_labels"],
                    "paired_labels": labels,
                }
            extensions.validate_arrays(item, retained, parents=records, check=check)
    for i, record in enumerate(chain):
        check()
        if i:
            parent = chain[i - 1]
            if record["kind"] == "corrected-labels":
                child = w.project.load_array(record["arrays"]["labels"])
                _correction(parent, record, labels, child)
                labels = child
            elif record["arrays"] != parent["arrays"]:
                raise ValueError("Remeasurement changed the saved segmentation arrays.")
            else:
                extensions.validate_remeasured_array(record, labels)
        if record["kind"] not in _EXTENSIONS:
            _measurements(record, labels, geometry, plane, source)
    return planes, labels


@dataclass(frozen=True, slots=True)
class MaskField:
    nuclei: bool
    source: dict
    records: dict
    reviews: dict
    planes: tuple[np.ndarray, ...]
    labels: np.ndarray

    def recheck(self, w, mask, grants, check):
        """No changed source, edited dependency, exclusion, or replaced array can publish."""
        if _source(w, mask, check)[0] != self.source:
            raise ValueError("The source changed during profiling.")
        _, current, latest = _revisions(
            w.project, mask["id"], mask["revision_hash"], grants, check, nuclei=self.nuclei
        )
        if self.reviews != latest or self.records != current:
            raise ValueError("A mask revision or review changed during profiling.")
        for record in self.records.values():
            for descriptor in record["arrays"].values():
                check()
                w.project.verify_array(descriptor)
        check()


def recheck_scores(workbench, result, revisions, check):
    """Only after the entire authorized result graph and its arrays have been reverified."""
    _revisions(
        workbench.project, result["id"], result["revision_hash"], revisions, check, nuclei=False
    )
    _source(workbench, result, check)


def read_field(
    workbench: Workbench,
    identity: str,
    revision: str,
    channels: tuple[int, ...],
    *,
    nuclei: bool,
    validate: Callable,
    grants: Mapping[str, str] | None,
    check: Callable,
) -> MaskField:
    """Resolve the granted chain before pixel access and apply model bounds before loading."""
    checked_id(identity)
    if not isinstance(revision, str) or not SHA_PATTERN.fullmatch(revision):
        raise ValueError("An exact saved mask revision hash is required.")
    try:
        chain, records, reviews = _revisions(
            workbench.project, identity, revision, grants, check, nuclei=nuclei
        )
        result = records[identity]
        source, selection, geometry = _source(workbench, result, check)
        validate(source["metadata"], selection, len(result["provenance"]["measurements"]))
        planes, labels = _inputs(
            workbench, chain, records, source, selection, geometry, channels, check
        )
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise ValueError("The saved mask or source metadata is incomplete or invalid.") from exc
    return MaskField(nuclei, source, records, reviews, planes, labels)
