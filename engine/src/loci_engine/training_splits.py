"""Pure-Python private-research training split validator, canonical digest, and summary.

This module validates pre-extracted metadata rows for private model development
without performing filesystem or study I/O. It enforces partition isolation across
sources, researcher-declared acquisition groups, and non-empty label masks, while
keeping private research permissions distinct from commercial or redistribution claims.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from typing import Any

SCHEMA_VERSION = "loci.training-split/v1"
MIN_ROWS = 1
MAX_ROWS = 4096
MAX_GROUP_LENGTH = 80
MAX_BASIS_LENGTH = 240
MAX_OBJECTS = 1_000_000
MIN_DIMENSION = 8
MAX_DIMENSION = 65_536
MAX_AREA = 64 * 1024**2

PARTITIONS: tuple[str, ...] = ("train", "validation", "test")
REFERENCES: frozenset[str] = frozenset({"reviewed", "teacher"})
COVERAGES: frozenset[str] = frozenset({"complete", "negative"})

_SPLIT_KEYS: frozenset[str] = frozenset(
    {"schema", "rows", "exploratory", "rights", "counts", "digest", "warnings"}
)
_RIGHTS_KEYS: frozenset[str] = frozenset(
    {"private_training", "remote_training", "export_weights", "basis"}
)
_COUNT_KEYS: frozenset[str] = frozenset(PARTITIONS)
_ROW_KEYS: frozenset[str] = frozenset(
    {
        "id",
        "group",
        "split",
        "reference",
        "coverage",
        "objects",
        "height",
        "width",
        "source_sha256",
        "source_id",
        "revision_hash",
        "image_sha256",
        "labels_sha256",
    }
)

_HEX32_RE = re.compile(r"[0-9a-f]{32}\Z")
_SHA256_RE = re.compile(r"[0-9a-f]{64}\Z")
_UNSPACED_SLASH_RE = re.compile(r"(?<! )/|/(?! )")
_TILDE_TOKEN_RE = re.compile(r"(?:^|\s)~")
_DOT_SEGMENT_RE = re.compile(r"(?:^|\s)\.\.?(?:$|\s)")
_DRIVE_PREFIX_RE = re.compile(r"(?:^|\s)[A-Za-z]:\S")
_URI_SCHEME_RE = re.compile(
    r"(?:^|\s)(?:file|https?|ftp|ssh|sftp|scp|s3|gs|smb):",
    re.IGNORECASE,
)
_ENV_VAR_RE = re.compile(r"\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%")
_FILENAME_EXT_RE = re.compile(
    r"(?:^|\s|\w)\.(?:tiff?|zarr|png|jpe?g|bmp|gif|webp|nd2|lif|czi|ims|svs|ndpi|"
    r"scn|mrxs|vsi|dcm|nii|npz|npy|h5|hdf5|sqlite3?|db|json|csv|tsv|parquet|pt|pth|"
    r"onnx|safetensors|locipack)(?=$|[\s,;:!?'\"()\[\]{}])",
    re.IGNORECASE,
)

_UNICODE_SLASHES: frozenset[str] = frozenset({"\u2044", "\u2215", "\u29f5", "\uff0f", "\uff3c"})
_FORBIDDEN_TEXT_CHARS: frozenset[str] = frozenset({"<", ">", "`"})
_NONFINITE_GROUP_TOKENS: frozenset[str] = frozenset(
    {
        "nan",
        "+nan",
        "-nan",
        "inf",
        "+inf",
        "-inf",
        "infinity",
        "+infinity",
        "-infinity",
    }
)


class TrainingSplitError(ValueError):
    """Raised when a training split violates structural, safety, or leakage invariants.

    Error messages intentionally omit caller-supplied strings and paths.
    """


def _check_exact_dict_keys(
    mapping: Any,
    expected: frozenset[str],
    error_message: str,
) -> dict[str, Any]:
    if type(mapping) is not dict or len(mapping) != len(expected):
        raise TrainingSplitError(error_message)
    for key in mapping:
        if type(key) is not str or key not in expected:
            raise TrainingSplitError(error_message)
    return mapping


def _is_disallowed_char(ch: str) -> bool:
    category = unicodedata.category(ch)
    return (
        category[0] == "C"
        or category in {"Zl", "Zp"}
        or ch in _UNICODE_SLASHES
        or ch in _FORBIDDEN_TEXT_CHARS
    )


def _has_path_like_pattern(nfkc_text: str) -> bool:
    return bool(
        _TILDE_TOKEN_RE.search(nfkc_text)
        or _DOT_SEGMENT_RE.search(nfkc_text)
        or _DRIVE_PREFIX_RE.search(nfkc_text)
        or _URI_SCHEME_RE.search(nfkc_text)
        or _ENV_VAR_RE.search(nfkc_text)
        or _FILENAME_EXT_RE.search(nfkc_text)
    )


def _validate_safe_text(
    value: Any,
    *,
    max_length: int,
    error_message: str,
) -> tuple[str, str]:
    if type(value) is not str or not (1 <= len(value) <= max_length):
        raise TrainingSplitError(error_message)
    try:
        value.encode("utf-8")
    except UnicodeError:
        raise TrainingSplitError(error_message) from None

    nfkc = unicodedata.normalize("NFKC", value)
    if any(_is_disallowed_char(ch) for ch in value) or any(_is_disallowed_char(ch) for ch in nfkc):
        raise TrainingSplitError(error_message)
    if "${" in nfkc or "$(" in nfkc:
        raise TrainingSplitError(error_message)

    stripped = nfkc.strip()
    if not stripped or stripped.startswith(("=", "@")) or not any(ch.isalnum() for ch in stripped):
        raise TrainingSplitError(error_message)
    return value, nfkc


def _validate_group(value: Any) -> tuple[str, str]:
    error_message = "Invalid or unsafe acquisition group token."
    raw, nfkc = _validate_safe_text(
        value,
        max_length=MAX_GROUP_LENGTH,
        error_message=error_message,
    )
    if "/" in raw or "\\" in raw or "/" in nfkc or "\\" in nfkc or _has_path_like_pattern(nfkc):
        raise TrainingSplitError(error_message)
    normalized = " ".join(nfkc.split()).casefold()
    if normalized in _NONFINITE_GROUP_TOKENS:
        raise TrainingSplitError(error_message)
    return raw, normalized


def _validate_basis(value: Any) -> str:
    error_message = "Invalid rights basis text."
    raw, nfkc = _validate_safe_text(
        value,
        max_length=MAX_BASIS_LENGTH,
        error_message=error_message,
    )
    if (
        "\\" in raw
        or "\\" in nfkc
        or _UNSPACED_SLASH_RE.search(raw)
        or _UNSPACED_SLASH_RE.search(nfkc)
        or _has_path_like_pattern(nfkc)
    ):
        raise TrainingSplitError(error_message)
    return raw


def _validate_hex32(value: Any, error_message: str) -> str:
    if type(value) is not str or not _HEX32_RE.fullmatch(value):
        raise TrainingSplitError(error_message)
    return value


def _validate_sha256(value: Any, error_message: str) -> str:
    if type(value) is not str or not _SHA256_RE.fullmatch(value):
        raise TrainingSplitError(error_message)
    return value


def _validate_exact_int(value: Any, low: int, high: int, error_message: str) -> int:
    if type(value) is not int or not (low <= value <= high):
        raise TrainingSplitError(error_message)
    return value


def _validate_rights(rights: Any) -> dict[str, Any]:
    checked = _check_exact_dict_keys(
        rights,
        _RIGHTS_KEYS,
        "Invalid training split rights declaration.",
    )
    private_training = checked["private_training"]
    remote_training = checked["remote_training"]
    export_weights = checked["export_weights"]
    if (
        type(private_training) is not bool
        or type(remote_training) is not bool
        or type(export_weights) is not bool
    ):
        raise TrainingSplitError("Rights flags must be booleans.")
    if private_training is not True:
        raise TrainingSplitError("Private training permission is required.")
    basis = _validate_basis(checked["basis"])
    return {
        "private_training": True,
        "remote_training": remote_training,
        "export_weights": export_weights,
        "basis": basis,
    }


def _validate_row(row: Any) -> tuple[dict[str, Any], str]:
    checked = _check_exact_dict_keys(
        row,
        _ROW_KEYS,
        "Training split row must be a dictionary with exact required keys.",
    )
    row_id = _validate_hex32(checked["id"], "Invalid row identifier.")
    group, normalized_group = _validate_group(checked["group"])

    split = checked["split"]
    if type(split) is not str or split not in _COUNT_KEYS:
        raise TrainingSplitError("Invalid split partition name.")

    reference = checked["reference"]
    if type(reference) is not str or reference not in REFERENCES:
        raise TrainingSplitError("Invalid label reference kind.")
    if split == "test" and reference == "teacher":
        raise TrainingSplitError("Teacher masks cannot be used in the independent test split.")

    coverage = checked["coverage"]
    if type(coverage) is not str or coverage not in COVERAGES:
        raise TrainingSplitError("Invalid annotation coverage kind.")

    objects = _validate_exact_int(
        checked["objects"],
        0,
        MAX_OBJECTS,
        "Invalid row object count.",
    )
    if coverage == "negative" and objects != 0:
        raise TrainingSplitError("Negative coverage requires zero foreground objects.")
    if coverage == "complete" and objects == 0:
        raise TrainingSplitError("Complete foreground coverage requires a positive object count.")

    height = _validate_exact_int(
        checked["height"],
        MIN_DIMENSION,
        MAX_DIMENSION,
        "Invalid crop dimensions.",
    )
    width = _validate_exact_int(
        checked["width"],
        MIN_DIMENSION,
        MAX_DIMENSION,
        "Invalid crop dimensions.",
    )
    if height * width > MAX_AREA:
        raise TrainingSplitError("Crop area exceeds the maximum allowed pixel budget.")

    source_sha256 = _validate_sha256(checked["source_sha256"], "Invalid source SHA-256 digest.")
    source_id = _validate_hex32(checked["source_id"], "Invalid source identifier.")
    revision_hash = _validate_sha256(
        checked["revision_hash"],
        "Invalid label revision SHA-256 digest.",
    )
    image_sha256 = _validate_sha256(
        checked["image_sha256"],
        "Invalid decoded image SHA-256 digest.",
    )
    labels_sha256 = _validate_sha256(
        checked["labels_sha256"],
        "Invalid decoded labels SHA-256 digest.",
    )

    clean_row: dict[str, Any] = {
        "id": row_id,
        "group": group,
        "split": split,
        "reference": reference,
        "coverage": coverage,
        "objects": objects,
        "height": height,
        "width": width,
        "source_sha256": source_sha256,
        "source_id": source_id,
        "revision_hash": revision_hash,
        "image_sha256": image_sha256,
        "labels_sha256": labels_sha256,
    }
    return clean_row, normalized_group


def _canonical_digest(payload_without_digest: dict[str, Any]) -> str:
    try:
        encoded = json.dumps(
            payload_without_digest,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
            ensure_ascii=True,
        )
    except (TypeError, ValueError):
        raise TrainingSplitError("Training split contains non-canonical JSON values.") from None
    return hashlib.sha256(encoded.encode("ascii")).hexdigest()


def _exact_equal(left: Any, right: Any) -> bool:
    if type(left) is not type(right):
        return False
    if type(left) is dict:
        if len(left) != len(right) or any(type(key) is not str for key in left):
            return False
        return all(key in left and _exact_equal(left[key], right[key]) for key in right)
    if type(left) is list:
        return len(left) == len(right) and all(
            _exact_equal(a, b) for a, b in zip(left, right, strict=True)
        )
    return bool(left == right)


def freeze_split(
    rows: list[dict[str, Any]],
    *,
    exploratory: bool,
    rights: dict[str, Any],
) -> dict[str, Any]:
    """Validate and freeze a deterministic private-research training split record."""
    if type(exploratory) is not bool:
        raise TrainingSplitError("exploratory must be a boolean.")
    clean_rights = _validate_rights(rights)

    if type(rows) is not list or not (MIN_ROWS <= len(rows) <= MAX_ROWS):
        raise TrainingSplitError("Rows must be a list of 1 to 4096 row dictionaries.")

    validated: list[tuple[dict[str, Any], str]] = [_validate_row(item) for item in rows]

    seen_ids: set[str] = set()
    seen_images: set[str] = set()
    seen_revisions: set[str] = set()

    source_id_to_sha: dict[str, str] = {}
    source_id_split: dict[str, str] = {}
    source_sha_split: dict[str, str] = {}
    group_split: dict[str, str] = {}
    nonempty_label_split: dict[str, str] = {}
    negative_label_hashes: set[str] = set()

    counts: dict[str, int] = {partition: 0 for partition in PARTITIONS}
    foreground_counts: dict[str, int] = {partition: 0 for partition in PARTITIONS}
    groups_by_split: dict[str, set[str]] = {partition: set() for partition in PARTITIONS}
    has_teacher = False

    for clean_row, normalized_group in validated:
        row_id = clean_row["id"]
        image_sha = clean_row["image_sha256"]
        revision_sha = clean_row["revision_hash"]
        if row_id in seen_ids or image_sha in seen_images or revision_sha in seen_revisions:
            raise TrainingSplitError(
                "Duplicate row identifier, decoded image digest, or label revision digest."
            )
        seen_ids.add(row_id)
        seen_images.add(image_sha)
        seen_revisions.add(revision_sha)

        split = clean_row["split"]
        source_id = clean_row["source_id"]
        source_sha = clean_row["source_sha256"]
        labels_sha = clean_row["labels_sha256"]
        coverage = clean_row["coverage"]

        prior_sha = source_id_to_sha.setdefault(source_id, source_sha)
        if prior_sha != source_sha:
            raise TrainingSplitError("Conflicting source file digest for source identifier.")

        if source_id_split.setdefault(source_id, split) != split:
            raise TrainingSplitError("Source identifier leaks across split partitions.")
        if source_sha_split.setdefault(source_sha, split) != split:
            raise TrainingSplitError("Source file digest leaks across split partitions.")
        if group_split.setdefault(normalized_group, split) != split:
            raise TrainingSplitError(
                "Acquisition group leaks or conflicts across split partitions."
            )

        if coverage == "negative":
            if labels_sha in nonempty_label_split:
                raise TrainingSplitError(
                    "Label digest cannot represent both negative and foreground masks."
                )
            negative_label_hashes.add(labels_sha)
        else:
            if labels_sha in negative_label_hashes:
                raise TrainingSplitError(
                    "Label digest cannot represent both negative and foreground masks."
                )
            if nonempty_label_split.setdefault(labels_sha, split) != split:
                raise TrainingSplitError("Non-empty label digest leaks across split partitions.")
            foreground_counts[split] += 1

        counts[split] += 1
        groups_by_split[split].add(normalized_group)
        if clean_row["reference"] == "teacher":
            has_teacher = True

    if foreground_counts["train"] < 1:
        raise TrainingSplitError("Training split requires at least one foreground training field.")

    if not exploratory and (
        foreground_counts["validation"] < 1
        or foreground_counts["test"] < 1
        or not groups_by_split["train"]
        or not groups_by_split["validation"]
        or not groups_by_split["test"]
    ):
        raise TrainingSplitError(
            "Non-exploratory split requires separate train, validation, and test "
            "acquisition groups with foreground fields."
        )

    warnings: list[str] = [
        "User-supplied acquisition group names do not establish biological independence."
    ]
    if exploratory:
        warnings.append("Exploratory split does not establish independent held-out accuracy.")

    missing_partitions = [
        partition for partition in ("validation", "test") if foreground_counts[partition] == 0
    ]
    if missing_partitions or len(group_split) < 3:
        missing_text = " and ".join(missing_partitions) if missing_partitions else "separate"
        warnings.append(
            f"Missing {missing_text} foreground acquisition groups for held-out evaluation."
        )

    if has_teacher:
        warnings.append(
            "Teacher masks are pseudo-labels; reported scores measure pseudo-label agreement, "
            "not independent biological accuracy."
        )

    sorted_rows = sorted((item[0] for item in validated), key=lambda item: item["id"])
    payload_without_digest: dict[str, Any] = {
        "schema": SCHEMA_VERSION,
        "rows": sorted_rows,
        "exploratory": exploratory,
        "rights": clean_rights,
        "counts": counts,
        "warnings": warnings,
    }
    digest = _canonical_digest(payload_without_digest)
    return {
        "schema": SCHEMA_VERSION,
        "rows": sorted_rows,
        "exploratory": exploratory,
        "rights": clean_rights,
        "counts": counts,
        "digest": digest,
        "warnings": warnings,
    }


def verify_split(split: dict[str, Any]) -> None:
    """Re-freeze and verify exact schema, types, invariants, ordering, counts, and digest."""
    checked = _check_exact_dict_keys(
        split,
        _SPLIT_KEYS,
        "Invalid frozen training split structure.",
    )
    if type(checked["schema"]) is not str or checked["schema"] != SCHEMA_VERSION:
        raise TrainingSplitError("Unsupported training split schema.")
    if type(checked["digest"]) is not str or not _SHA256_RE.fullmatch(checked["digest"]):
        raise TrainingSplitError("Invalid frozen training split digest.")
    if type(checked["exploratory"]) is not bool:
        raise TrainingSplitError("exploratory must be a boolean.")
    if type(checked["rows"]) is not list:
        raise TrainingSplitError("Rows must be a list of row dictionaries.")
    if type(checked["rights"]) is not dict:
        raise TrainingSplitError("Invalid training split rights declaration.")

    counts = _check_exact_dict_keys(
        checked["counts"],
        _COUNT_KEYS,
        "Invalid training split counts mapping.",
    )
    for count_value in counts.values():
        if type(count_value) is not int or count_value < 0:
            raise TrainingSplitError("Training split counts must be non-negative integers.")

    warnings = checked["warnings"]
    if type(warnings) is not list or any(type(item) is not str for item in warnings):
        raise TrainingSplitError("Training split warnings must be a list of strings.")

    expected = freeze_split(
        checked["rows"],
        exploratory=checked["exploratory"],
        rights=checked["rights"],
    )
    if not _exact_equal(checked, expected):
        raise TrainingSplitError(
            "Frozen training split does not match canonical re-frozen state or digest."
        )


def summarize_split(split: dict[str, Any]) -> dict[str, Any]:
    """Verify a frozen training split and return a deterministic pure-JSON dataset summary."""
    verify_split(split)
    foreground_counts = {partition: 0 for partition in PARTITIONS}
    negative_counts = {partition: 0 for partition in PARTITIONS}
    object_counts = {partition: 0 for partition in PARTITIONS}
    reviewed_counts = {partition: 0 for partition in PARTITIONS}
    teacher_counts = {partition: 0 for partition in PARTITIONS}
    groups_by_split: dict[str, set[str]] = {partition: set() for partition in PARTITIONS}
    sources_by_split: dict[str, set[str]] = {partition: set() for partition in PARTITIONS}

    for row in split["rows"]:
        partition = row["split"]
        _, normalized_group = _validate_group(row["group"])
        groups_by_split[partition].add(normalized_group)
        sources_by_split[partition].add(row["source_id"])
        object_counts[partition] += row["objects"]
        if row["coverage"] == "complete":
            foreground_counts[partition] += 1
        else:
            negative_counts[partition] += 1
        if row["reference"] == "reviewed":
            reviewed_counts[partition] += 1
        else:
            teacher_counts[partition] += 1

    return {
        "schema": SCHEMA_VERSION,
        "digest": split["digest"],
        "exploratory": split["exploratory"],
        "rights": dict(split["rights"]),
        "total_rows": len(split["rows"]),
        "counts": dict(split["counts"]),
        "foreground_counts": foreground_counts,
        "negative_counts": negative_counts,
        "object_counts": object_counts,
        "reviewed_counts": reviewed_counts,
        "teacher_counts": teacher_counts,
        "group_counts": {partition: len(groups_by_split[partition]) for partition in PARTITIONS},
        "source_counts": {partition: len(sources_by_split[partition]) for partition in PARTITIONS},
        "warnings": list(split["warnings"]),
    }


__all__ = [
    "COVERAGES",
    "MAX_AREA",
    "MAX_BASIS_LENGTH",
    "MAX_DIMENSION",
    "MAX_GROUP_LENGTH",
    "MAX_OBJECTS",
    "MAX_ROWS",
    "MIN_DIMENSION",
    "MIN_ROWS",
    "PARTITIONS",
    "REFERENCES",
    "SCHEMA_VERSION",
    "TrainingSplitError",
    "freeze_split",
    "summarize_split",
    "verify_split",
]
