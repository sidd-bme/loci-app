"""Bind complete native label fields to reviewed revisions in a private study."""

from __future__ import annotations

import math
import uuid

import numpy as np

from .quantitative import MAX_WORKING_BYTES
from .research_project import checked_id
from .research_review import review_sha256
from .training_config import digest, exact_keys
from .training_files import identifier
from .training_pixels import normalize, pixel_hash
from .training_preview import layers
from .training_splits import MAX_ROWS, _validate_group, freeze_split, summarize_split, verify_split

DATASET = "training_dataset"
DATA_SCHEMA = "loci.study-training-set/v1"
INPUT_KEYS = {
    "result_id",
    "revision_hash",
    "review_sha256",
    "reference",
    "coverage",
    "group",
    "split",
    "minutes",
}
BINDING_KEYS = {
    "id",
    "revision_hash",
    "source_id",
    "source_sha256",
    "review_sha256",
    "selection",
    "channel_sha256",
    "geometry",
    "mapping",
    "objects",
    "height",
    "width",
    "image_sha256",
    "labels_sha256",
    "border_objects",
    "saturation",
    "minutes",
}
NAME = "Enter a short name without a filename or path"


def display_name(name):
    try:
        text, _ = _validate_group(name)
    except ValueError as exc:
        raise ValueError(NAME) from exc
    if text != name.strip():
        raise ValueError(NAME)
    return text


def seal(record):
    if "digest" in record:
        raise ValueError("Expected a new training record")
    return {**record, "digest": digest(record)}


def checked(record, schema):
    if (
        type(record) is not dict
        or record.get("schema") != schema
        or record.get("digest") != digest({k: v for k, v in record.items() if k != "digest"})
    ):
        raise ValueError("The saved training record failed its integrity check")
    return record


def get_document(project, kind, key):
    records = project.documents(kind, document_id=checked_id(key))
    if len(records) != 1 or records[0]["kind"] != kind or records[0]["id"] != key:
        raise ValueError("This training record is unavailable in the active study")
    return records[0]


def scalar_input(wb, source_id, selection, *, check=None):
    """Read the actual level-zero grid, never a display or cached preview."""
    if (
        type(selection) is not dict
        or set(selection) != {"level", "t", "z", "c", "x", "y", "height", "width"}
        or selection["level"] != 0
    ):
        raise ValueError("Choose a native single-plane region at level zero")
    source = wb.project.source(source_id, verify=True, check=check)
    resolved = wb.selection(source_id, selection)
    h, w = resolved["height"], resolved["width"]
    if h * w > 64 * 1024**2 or max(h, w) > 65536 or min(h, w) < 8:
        raise ValueError("Choose a native plane of 8 to 65536 pixels per side, up to 64 Mi pixels")
    array, geometry, actual = wb.load_scalar(
        source_id, resolved, allow_rgb=True, working_bytes=MAX_WORKING_BYTES, check=check
    )
    if actual != selection or array.shape[:2] != (h, w):
        raise ValueError("The source selection changed")
    if array.ndim == 3:
        if (
            array.dtype not in (np.dtype("uint8"), np.dtype("uint16"))
            or array.shape[2] not in (3, 4)
            or resolved["c"] != 0
            or array.shape[2] == 4
            and np.any(array[..., 3] != np.iinfo(array.dtype).max)
        ):
            raise ValueError("Choose an opaque RGB field or one native scalar channel")
        samples = array[..., :3]
        from skimage.color import rgb2gray

        image = rgb2gray(samples)
        mapping = {"mode": "rgb_intensity", "method": "skimage.color.rgb2gray"}
    elif array.ndim == 2:
        image = samples = array
        mapping = {"mode": "channel", "channel": actual["c"]}
    else:
        raise ValueError("One scalar channel or opaque RGB field is required")
    if image.dtype.kind not in "uif" or not np.isfinite(image).all():
        raise ValueError("The training image must contain finite scalar intensities")
    saturation = None
    if samples.dtype.kind in "iu":
        info = np.iinfo(samples.dtype)
        saturation = {
            "minimum": int(np.count_nonzero(samples == info.min)),
            "maximum": int(np.count_nonzero(samples == info.max)),
            "samples": int(samples.size),
        }
    return (
        image,
        geometry,
        {
            "selection": actual,
            "source_id": source_id,
            "source_sha256": source["sha256"],
            "mapping": mapping,
            "channel_sha256": digest(wb.channel_metadata(source_id)),
            "geometry": geometry.to_dict(),
            "saturation": saturation,
            "height": h,
            "width": w,
            "image_sha256": pixel_hash(image),
        },
    )


def _review(project, result_id, revision):
    review = project.review_state(result_id)
    if review and (review["disposition"] == "excluded" or review["revision_hash"] != revision):
        raise ValueError("Excluded or stale results cannot supply training labels")
    human = bool(review and review["actor"] == "human" and review["disposition"] == "reviewed")
    return review_sha256(review), human


def inspect_pair(wb, result_id, revision, *, minutes=None, check=None):
    from .research_annotation_evaluation import _parent, _resolved_selection

    checked_id(result_id)
    identifier(revision, 64)
    result = wb.project.result(result_id, check=check, verify_scientific_arrays=False)
    if result["revision_hash"] != revision:
        raise ValueError("The chosen label revision changed")
    _parent(result, "instances")
    selection = _resolved_selection(result)
    image, geometry, identity = scalar_input(wb, result["source_id"], selection, check=check)
    if result["source_sha256"] != identity["source_sha256"] or digest(
        result["provenance"]["geometry"]
    ) != digest(geometry.to_dict()):
        raise ValueError("The label grid and source geometry disagree")
    wb.project.validate_result_arrays(result, check=check, working_bytes=MAX_WORKING_BYTES)
    labels = wb.project.load_array(result["arrays"]["labels"])
    if (
        labels.shape != image.shape
        or labels.dtype.kind not in "iu"
        or labels.min() < 0
        or labels.max() > 2**32 - 1
    ):
        raise ValueError("Labels must be integer instance IDs on the exact native image")
    labels = labels.astype(np.uint32, copy=False)
    review, human = _review(wb.project, result_id, revision)
    edges = np.concatenate((labels[0], labels[-1], labels[:, 0], labels[:, -1]))
    if minutes is not None and (
        type(minutes) not in (float, int)
        or not 0 <= minutes <= 1_000_000
        or not math.isfinite(minutes)
    ):
        raise ValueError("Enter observed correction time in minutes or leave it blank")
    binding = {
        **identity,
        "id": result_id,
        "revision_hash": revision,
        "review_sha256": review,
        "objects": int(np.count_nonzero(np.unique(labels))),
        "labels_sha256": pixel_hash(labels),
        "border_objects": int(np.count_nonzero(np.unique(edges))),
        "minutes": minutes,
    }
    return image, labels, binding, human


def field_preview(wb, request, *, detail=False):
    exact_keys(request, {"result_id", "revision_hash"}, "Training example")
    image, labels, binding, human = inspect_pair(wb, request["result_id"], request["revision_hash"])
    images, info = layers(wb, image, [labels], side=384, detail=detail)
    return {
        **info,
        "field": binding,
        "human_reviewed": human,
        "image": images[1],
        "raw": images[0],
    }


def _split_row(binding, selection):
    return {
        k: binding[k]
        for k in (
            "id",
            "source_id",
            "source_sha256",
            "revision_hash",
            "image_sha256",
            "labels_sha256",
            "height",
            "width",
            "objects",
        )
    } | {k: selection[k] for k in ("reference", "group", "split", "coverage")}


def _check_partition_history(project, split=None):
    """Do not quietly release a sealed test field through another dataset."""
    from .training_exposure import AcquisitionIndex

    index = AcquisitionIndex(project)
    test = {}

    def remember(key, held):
        if test.setdefault(key, held) != held:
            raise ValueError("A field or group cannot cross a previously sealed test split")

    for doc in [*project.documents(DATASET), None]:
        if doc is not None:
            other = checked(doc["data"], DATA_SCHEMA)["split"]
            verify_split(other)
        elif split is not None:
            other = split
        else:
            break
        partitions = {}
        for row in other["rows"]:
            held = row["split"] == "test"
            for key in index.field(row):
                remember(key, held)
                if partitions.setdefault(key, row["split"]) != row["split"]:
                    raise ValueError("A source and its derivatives must stay in one partition")
    if split is not None:
        index.check_saved_predictions(split["rows"])


def freeze(wb, request, *, check=None):
    exact_keys(request, {"name", "fields", "exploratory", "rights"}, "Freeze training examples")
    name = display_name(request["name"])
    fields = request["fields"]
    if type(fields) is not list or not 1 <= len(fields) <= MAX_ROWS:
        raise ValueError("Choose 1 to 4096 examples")
    rows = []
    bindings = {}
    for item in fields:
        if check:
            check()
        exact_keys(item, INPUT_KEYS, "Training field")
        key = item["result_id"]
        image, _, binding, human = inspect_pair(
            wb, key, item["revision_hash"], minutes=item["minutes"], check=check
        )
        normalize(image, 1)
        if binding["review_sha256"] != item["review_sha256"]:
            raise ValueError("A review changed. Inspect the field again")
        if item["reference"] == "reviewed" and not human:
            raise ValueError(
                "Review the complete field as a person before using it as reviewed labels"
            )
        if (
            item["reference"] == "teacher"
            and not request["exploratory"]
            and item["split"] == "validation"
        ):
            raise ValueError("For a non-exploratory fit, choose reviewed validation fields")
        rows.append(_split_row(binding, item))
        bindings[key] = binding
    split = freeze_split(rows, exploratory=request["exploratory"], rights=request["rights"])
    record = seal({"schema": DATA_SCHEMA, "name": name, "split": split, "bindings": bindings})

    def guard():
        if check:
            check()
        _check_partition_history(wb.project, split)
        for key, binding in bindings.items():
            review, _ = _review(wb.project, key, binding["revision_hash"])
            if review != binding["review_sha256"]:
                raise ValueError("A field review changed before the dataset was frozen")

    key = uuid.uuid4().hex
    doc = wb.project.put_document(
        DATASET, key, record, expected_revision=0, publication_guard=guard
    )
    return {"dataset": dataset_summary(doc)}


def verify_dataset(doc):
    if doc.get("kind") != DATASET or doc.get("revision") != 1:
        raise ValueError("Expected a frozen training dataset")
    record = checked(doc["data"], DATA_SCHEMA)
    split = record["split"]
    verify_split(split)
    display_name(record["name"])
    if set(record["bindings"]) != {row["id"] for row in split["rows"]}:
        raise ValueError("Training field list changed")
    for row in split["rows"]:
        b = record["bindings"][row["id"]]
        exact_keys(b, BINDING_KEYS, "Frozen training field")
        if digest(_split_row(b, row)) != digest(row):
            raise ValueError("The frozen label revision changed")
    return record


def dataset_summary(doc):
    data = verify_dataset(doc)
    split = data["split"]
    return {
        "id": doc["id"],
        "name": data["name"],
        "digest": data["digest"],
        "created_at": doc["updated_at"],
        "exploratory": split["exploratory"],
        "rights": split["rights"],
        "summary": summarize_split(split),
        "warnings": split["warnings"],
        "counts": split["counts"],
    }


def load_dataset(project, dataset_id, expected):
    record = verify_dataset(get_document(project, DATASET, dataset_id))
    if record["digest"] != identifier(expected, 64):
        raise ValueError("The frozen dataset changed. Prepare a new training plan")
    return record


def bound_pair(wb, dataset, row, *, check=None):
    stored = dataset["bindings"][row["id"]]
    x, y, current, human = inspect_pair(
        wb, row["id"], row["revision_hash"], minutes=stored["minutes"], check=check
    )
    if digest(current) != digest(stored) or row["reference"] == "reviewed" and not human:
        raise ValueError(
            "A source, label, channel, geometry or review changed. Freeze a new dataset"
        )
    return x, y
