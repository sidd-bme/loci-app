"""Shared verified producer capabilities and channel-index key resolution.

Single source of truth for which saved result kinds produce editable,
comparable, spot-countable, and remeasurable native label grids, and for
mapping literal legacy keys (``"{c + 1}: {name}"``) and ``"source_channel_{c}"``
keys strictly via verified channel declarations and measured indices.
"""

from __future__ import annotations

import hashlib
from typing import Any

from .quantitative import integer, measurement_channels
from .research_channels import validate_declarations
from .research_project import SHA_PATTERN, canonical_json, checked_text

# Native 2D/3D object-instance label producers (excluding foreground-region-only masks).
INSTANCE_LABEL_KINDS = frozenset(
    {
        "segmentation",
        "cell-segmentation",
        "adaptive-segmentation",
        "cellpose-segmentation",
        "model-segmentation",
        "external-labels",
        "corrected-labels",
        "remeasured-labels",
        "volume-correction",
        "controlled-method",
        "stardist-nuclei-2d",
        "instanseg-nuclei-2d",
        "instanseg-cells-2d",
        "microsam-box-2d",
        "livecell-cells-2d",
        "specialist-detections-2d",
        "tapenade-nuclei-3d",
        "plantseg-cells-3d",
    }
)

# Foreground-region-only label producers (no per-object instance semantics).
REGION_LABEL_KINDS = frozenset({"tissue-model-regions"})

# All saved 2D mask kinds eligible for Compare masks (`annotation_evaluation_run`).
# `annotation-reference` carries its own declared semantics (`instances` or `foreground-region`).
COMPARE_MASK_PARENT_KINDS = INSTANCE_LABEL_KINDS | REGION_LABEL_KINDS | {"annotation-reference"}

# Extension-validated model prediction kinds that permit creating an immutable
# child revision (`corrected-labels` / `remeasured-labels`) without mutating
# the original model prediction.
EDITABLE_EXTENSION_KINDS = frozenset(
    {
        "microsam-box-2d",
        "stardist-nuclei-2d",
        "instanseg-nuclei-2d",
        "instanseg-cells-2d",
        "livecell-cells-2d",
        "specialist-detections-2d",
        "tapenade-nuclei-3d",
        "plantseg-cells-3d",
    }
)

# Object-instance label kinds eligible for 3D stack spot-by-object counting.
SPOT_COUNT_LABEL_KINDS = INSTANCE_LABEL_KINDS

SCOPED_CHANNEL_METADATA_KEYS = frozenset(
    {"scope", "channel_metadata_sha256", "revision", "channels", "basis"}
)
FULL_CHANNEL_METADATA_KEYS = frozenset(
    {"source_id", "source_sha256", "original_names", "revision", "channels", "basis"}
)


def is_scoped_channel_metadata(record: Any) -> bool:
    """Return True if *record* is a selected-channels scoped channel snapshot."""
    return isinstance(record, dict) and record.get("scope") == "selected-channels"


def validate_scoped_channel_metadata(
    record: Any,
    *,
    channel_count: int | None = None,
) -> dict[int, dict[str, Any]]:
    """Validate a scoped channel_metadata snapshot without exposing unselected channels.

    Returns an ``{index: channel_entry}`` mapping keyed by original zero-based
    acquisition index.
    """
    if not isinstance(record, dict) or set(record) != SCOPED_CHANNEL_METADATA_KEYS:
        raise ValueError("Invalid scoped channel snapshot: exact declared fields are required")
    if record["scope"] != "selected-channels":
        raise ValueError("Unsupported scoped channel snapshot scope")
    sha = record["channel_metadata_sha256"]
    if not isinstance(sha, str) or not SHA_PATTERN.fullmatch(sha):
        raise ValueError("Invalid scoped channel snapshot hash")
    if type(record["revision"]) is not int or record["revision"] < 0:
        raise ValueError("Invalid scoped channel snapshot revision")
    checked_text(record["basis"], "Channel declaration basis", 256)
    entries = record["channels"]
    if not isinstance(entries, list) or len(entries) > 256:
        raise ValueError("Invalid scoped channel snapshot entries")
    by_index: dict[int, dict[str, Any]] = {}
    previous = -1
    for item in entries:
        if not isinstance(item, dict):
            raise ValueError("Invalid scoped channel entry")
        index = integer(item.get("index"), "channel index", 0, 255)
        if index <= previous:
            raise ValueError("Scoped channel snapshot indices must be strictly increasing")
        if channel_count is not None and index >= channel_count:
            raise ValueError("Scoped channel snapshot index exceeds acquisition channels")
        # Validate individual declaration fields with the same validator rules.
        normalized = validate_declarations([{**item, "index": 0}], 1)[0]
        normalized["index"] = index
        if normalized != item:
            raise ValueError("Invalid scoped channel declaration entry")
        by_index[index] = item
        previous = index
    return by_index


def channel_entries_by_index(record: Any) -> dict[int, dict[str, Any]]:
    """Return ``{index: channel_entry}`` for either full or scoped channel_metadata."""
    if not isinstance(record, dict):
        return {}
    entries = record.get("channels")
    if not isinstance(entries, list):
        return {}
    result: dict[int, dict[str, Any]] = {}
    for item in entries:
        raw_index = item.get("index") if isinstance(item, dict) else None
        if type(raw_index) is not int or not 0 <= raw_index <= 255 or raw_index in result:
            raise ValueError("Channel declarations require unique explicit acquisition indices")
        result[raw_index] = item
    return result


def validate_producer_recipe(provenance: dict) -> None:
    """A reporter selection cannot repair or replace a producing recipe."""
    if "recipe" in provenance or "recipe_sha256" in provenance:
        recipe = provenance.get("recipe")
        if not isinstance(recipe, dict) or hashlib.sha256(
            canonical_json(recipe).encode()
        ).hexdigest() != provenance.get("recipe_sha256"):
            raise ValueError("Producing recipe hash mismatch")


def measurement_channel_metadata(provenance: dict) -> dict | None:
    """Return the declaration epoch used to name the stored object measurements."""
    return provenance.get("remeasurement", {}).get(
        "channel_metadata", provenance.get("channel_metadata")
    )


def validate_remeasurement(record: dict, parent: dict) -> None:
    """Verify immutable producer identity and the separate measurement receipt on read/write."""
    p = record["provenance"]
    receipt = p.get("remeasurement")
    if not isinstance(receipt, dict) or receipt.get("schema") != "loci.label-remeasurement/v1":
        raise ValueError("Missing or invalid label remeasurement receipt")
    validate_producer_recipe(p)
    original = parent["provenance"]
    if any(record[k] != parent[k] for k in ("source_id", "source_sha256")) or any(
        canonical_json(p.get(k)) != canonical_json(original.get(k))
        for k in ("recipe", "recipe_sha256", "selection", "geometry", "channel_metadata")
    ):
        raise ValueError("Remeasurement changed its exact producer binding")
    if record["kind"] == "remeasured-labels":
        if (
            receipt.get("parent_id") != parent["id"]
            or receipt.get("parent_revision_hash") != parent["revision_hash"]
            or not isinstance(receipt.get("labels_sha256"), str)
            or not SHA_PATTERN.fullmatch(receipt["labels_sha256"])
            or record["arrays"]["labels"] != parent["arrays"]["labels"]
        ):
            raise ValueError("Remeasurement parent revision or label grid mismatch")
    elif canonical_json(receipt) != canonical_json(original.get("remeasurement")):
        raise ValueError("Edit changed its retained remeasurement receipt")
    channels = measurement_channels(p.get("measurement_channels"), 256)
    if not channels or canonical_json(channels) != canonical_json(
        receipt.get("measurement_channels")
    ):
        raise ValueError("Remeasurement channel selection mismatch")
    measured = measurement_channel_metadata(p)
    producer = p.get("channel_metadata")
    if not isinstance(measured, dict) or not isinstance(producer, dict):
        raise ValueError("Remeasurement requires exact channel snapshots")
    if is_scoped_channel_metadata(producer):
        validate_scoped_channel_metadata(producer)
        entries = validate_scoped_channel_metadata(measured)
        if set(entries) != {p["selection"]["c"], *channels}:
            raise ValueError("Remeasurement exceeds its selected channel scope")
    else:
        names = producer.get("original_names")
        if (
            set(measured) != FULL_CHANNEL_METADATA_KEYS
            or measured["source_id"] != record["source_id"]
            or measured["source_sha256"] != record["source_sha256"]
            or not isinstance(names, list)
            or measured["original_names"] != names
        ):
            raise ValueError("Remeasurement channel/source binding mismatch")
        validate_declarations(measured["channels"], len(names))
        measurement_channels(channels, len(names))
        entries = channel_entries_by_index(measured)
    validate_channel_epoch_pair(producer, measured)
    source_keys = uses_source_channel_key(original)
    expected = {
        f"source_channel_{i}" if source_keys else f"{i + 1}: {entries[i]['name']}" for i in channels
    }
    rows = p.get("measurements")
    if not isinstance(rows, list) or any(
        not isinstance(row, dict)
        or not isinstance(row.get("intensity"), dict)
        or row["intensity"].keys() != expected
        for row in rows
    ):
        raise ValueError("Remeasured intensity keys disagree with the selected channels")


def validate_channel_epoch_pair(earlier: dict, later: dict) -> None:
    """Two selections of the same declaration revision must agree wherever they overlap."""
    if (
        type(earlier.get("revision")) is not int
        or type(later.get("revision")) is not int
        or not 0 <= earlier["revision"] <= later["revision"]
    ):
        raise ValueError("Channel declaration epochs are inconsistent")
    if earlier["revision"] != later["revision"]:
        return
    if is_scoped_channel_metadata(earlier):
        scoped = is_scoped_channel_metadata(later)
        digest = (
            later["channel_metadata_sha256"]
            if scoped
            else hashlib.sha256(canonical_json(later).encode()).hexdigest()
        )
        entries = channel_entries_by_index(later)
        if (
            earlier["channel_metadata_sha256"] != digest
            or earlier["basis"] != later["basis"]
            or any(
                entries.get(entry["index"]) != entry
                for entry in earlier["channels"]
                if not scoped or entry["index"] in entries
            )
        ):
            raise ValueError("Scoped channel snapshot disagrees with declaration epoch")
    elif earlier != later:
        raise ValueError("Channel declaration epochs are inconsistent")


def uses_source_channel_key(provenance: dict[str, Any]) -> bool:
    """Return True when stored measurements use ``source_channel_{c}`` keys.

    Inspects actual stored measurements first when present so remote Cellpose
    (which writes ``"{c+1}: {name}"`` despite having a ``model`` block) and
    local Cellpose / Adaptive / ONNX / Trained (which write ``"source_channel_{c}"``)
    are both handled faithfully without guessing.
    """
    rows = provenance.get("measurements")
    if isinstance(rows, list):
        for row in rows:
            if not isinstance(row, dict):
                continue
            intensity = row.get("intensity")
            if isinstance(intensity, dict) and intensity:
                return all(
                    isinstance(k, str) and k.startswith("source_channel_") for k in intensity
                )
    return bool(provenance.get("model")) and "remote_worker" not in provenance


def measured_channel_indices(provenance: dict[str, Any]) -> list[int]:
    """Return the explicit measured raw acquisition channel indices for *provenance*."""
    measured = provenance.get("measurement_channels")
    if measured is None and isinstance(provenance.get("recipe"), dict):
        measured = provenance["recipe"].get("measurement_channels")
    if measured is None and isinstance(provenance.get("cellpose"), dict):
        measured = provenance["cellpose"].get("measurement_channels")
    if not isinstance(measured, list):
        raise ValueError("Raw object channel lacks explicit measured acquisition indices")
    indices = [integer(idx, "measurement channel", 0, 255) for idx in measured]
    if len(indices) != len(set(indices)):
        raise ValueError("Raw object channel lacks unique measured acquisition indices")
    return indices


def resolve_measured_channel_key(
    provenance: dict[str, Any],
    descriptor_channel: str,
    producing_channels: dict[str, Any],
) -> dict[str, Any]:
    """Resolve *descriptor_channel* strictly via verified measured indices and declarations.

    Supports both ``"source_channel_{index}"`` and literal ``"{index + 1}: {name}"``
    without inferring unverified indices or exposing unauthorized channels.
    """
    by_index = channel_entries_by_index(producing_channels)
    measured = measured_channel_indices(provenance)
    candidates = []
    for index in measured:
        entry = by_index.get(index)
        if entry is None:
            raise ValueError("Raw object channel lacks a producing acquisition index")
        expected = {
            f"source_channel_{index}",
            f"{index + 1}: {entry['name']}",
        }
        if descriptor_channel in expected:
            candidates.append({"index": index, "name": descriptor_channel})
    if len(candidates) != 1:
        raise ValueError("Raw object channel has no unique actual producer binding")
    return candidates[0]


def can_edit_labels_result(record: dict[str, Any]) -> bool:
    """Return True if *record* can produce a verified child edit revision."""
    if record.get("schema") != "loci.research-result/v1":
        return False
    labels = record.get("arrays", {}).get("labels")
    if not isinstance(labels, dict) or labels.get("dtype") != "uint32":
        return False
    provenance = record.get("provenance", {})
    axes = provenance.get("geometry", {}).get("axes")
    if axes not in {"YX", "ZYX"}:
        return False
    kind = record.get("kind")
    if kind in {
        "annotation-agreement",
        "annotation-reference",
        "care-planaria-restoration-3d",
        "embryo-boundary-probability-3d",
        "puncta-centers-3d",
        "controlled-method",
        "morphometrics",
    }:
        return False
    if any(
        key in provenance
        for key in (
            "annotation_evaluation",
            "annotation_reference",
            "controlled_method",
            "morphometrics",
            "spatial",
            "perinuclear",
            "association",
            "tracking",
        )
    ):
        return False
    return kind in INSTANCE_LABEL_KINDS or kind in REGION_LABEL_KINDS


def can_remeasure_scalar_result(record: dict[str, Any]) -> bool:
    """Return True if *record* supports explicit scalar reporter-channel remeasurement."""
    if not can_edit_labels_result(record):
        return False
    provenance = record.get("provenance", {})
    if record.get("kind") in REGION_LABEL_KINDS or "tissue_model" in provenance:
        return False
    if any(
        key in provenance
        for key in (
            "derived_measurement_arrays",
            "stain_separation",
            "registration",
            "transform",
            "tissue_mask",
            "legacy_import",
        )
    ):
        return False
    return isinstance(provenance.get("selection"), dict)
