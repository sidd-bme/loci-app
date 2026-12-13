from __future__ import annotations

import copy
import hashlib
import json
import os
import subprocess
import sys
import traceback
from enum import IntEnum
from pathlib import Path
from typing import Any

import pytest

from loci_engine.training_splits import (
    MAX_AREA,
    MAX_BASIS_LENGTH,
    MAX_DIMENSION,
    MAX_GROUP_LENGTH,
    MAX_OBJECTS,
    MAX_ROWS,
    MIN_DIMENSION,
    SCHEMA_VERSION,
    TrainingSplitError,
    freeze_split,
    summarize_split,
    verify_split,
)


def _hex32(tag: str) -> str:
    return hashlib.sha256(tag.encode("utf-8")).hexdigest()[:32]


def _sha256(tag: str) -> str:
    return hashlib.sha256(tag.encode("utf-8")).hexdigest()


def _make_rights(**overrides: Any) -> dict[str, Any]:
    rights: dict[str, Any] = {
        "private_training": True,
        "remote_training": False,
        "export_weights": False,
        "basis": "Owner private research authorization 2026-12-13 (internal cell study).",
    }
    rights.update(overrides)
    return rights


def _make_row(
    index: int,
    *,
    split: str = "train",
    group: str = "Plate 01 well A",
    reference: str = "reviewed",
    coverage: str = "complete",
    objects: int = 5,
    height: int = 256,
    width: int = 256,
    **overrides: Any,
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": _hex32(f"row-{index}"),
        "group": group,
        "split": split,
        "reference": reference,
        "coverage": coverage,
        "objects": objects,
        "height": height,
        "width": width,
        "source_sha256": _sha256(f"source-file-{index}"),
        "source_id": _hex32(f"source-id-{index}"),
        "revision_hash": _sha256(f"revision-{index}"),
        "image_sha256": _sha256(f"crop-image-{index}"),
        "labels_sha256": _sha256(f"crop-labels-{index}"),
    }
    row.update(overrides)
    return row


def _valid_three_group_rows() -> list[dict[str, Any]]:
    return [
        _make_row(1, split="train", group="Plate 01 well A"),
        _make_row(2, split="validation", group="Plate 02 well B"),
        _make_row(3, split="test", group="Plate 03 well C"),
    ]


def test_pure_python_import_avoids_heavy_numerical_and_io_modules() -> None:
    engine_src = str(Path(__file__).resolve().parents[1] / "src")
    env = {
        **os.environ,
        "PYTHONPATH": engine_src,
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    code = (
        "import json, sys\n"
        "import loci_engine.training_splits as ts\n"
        "forbidden = {'numpy', 'scipy', 'tifffile', 'PIL', 'sqlite3', "
        "'loci_engine.research_project', 'loci_engine.training_manifest'}\n"
        "loaded = sorted(forbidden.intersection(sys.modules))\n"
        "print(json.dumps({'schema': ts.SCHEMA_VERSION, 'loaded': loaded}))\n"
    )
    completed = subprocess.run(
        [sys.executable, "-B", "-c", code],
        check=True,
        capture_output=True,
        text=True,
        env=env,
    )
    report = json.loads(completed.stdout.strip())
    assert report == {"schema": "loci.training-split/v1", "loaded": []}


def test_freeze_verify_roundtrip_canonical_digest_and_summary() -> None:
    empty_512_hash = _sha256("all-zero-512x512")
    empty_256_hash = _sha256("all-zero-256x256")
    shared_source_id = _hex32("shared-train-source")
    shared_source_sha = _sha256("shared-train-source-bytes")

    rows = [
        _make_row(
            10,
            split="test",
            group="-Dox Plate 03 (10 µm)",
            objects=12,
        ),
        _make_row(
            11,
            split="test",
            group="-Dox Plate 03 (10 µm)",
            coverage="negative",
            objects=0,
            labels_sha256=empty_512_hash,
        ),
        _make_row(
            20,
            split="train",
            group="+Dox Plate 01 well A",
            source_id=shared_source_id,
            source_sha256=shared_source_sha,
            objects=7,
        ),
        _make_row(
            21,
            split="train",
            group="+Dox Plate 01 well A",
            source_id=shared_source_id,
            source_sha256=shared_source_sha,
            coverage="negative",
            objects=0,
            labels_sha256=empty_512_hash,
        ),
        _make_row(
            30,
            split="validation",
            group="Plate 02: well B (10% FBS)",
            objects=4,
        ),
        _make_row(
            31,
            split="validation",
            group="Plate 02: well B (10% FBS)",
            coverage="negative",
            objects=0,
            height=128,
            width=128,
            labels_sha256=empty_256_hash,
        ),
    ]
    rights = _make_rights(
        remote_training=True,
        export_weights=True,
        basis="Owner private approval / internal study (10% FBS, 5% CO2, non-commercial).",
    )
    original_rows = copy.deepcopy(rows)
    original_rights = copy.deepcopy(rights)

    frozen = freeze_split(rows, exploratory=False, rights=rights)
    reordered = freeze_split(list(reversed(rows)), exploratory=False, rights=rights)

    assert rows == original_rows
    assert rights == original_rights
    assert frozen == reordered
    assert set(frozen) == {
        "schema",
        "rows",
        "exploratory",
        "rights",
        "counts",
        "digest",
        "warnings",
    }
    assert frozen["schema"] == SCHEMA_VERSION
    assert frozen["exploratory"] is False
    assert frozen["rights"] == original_rights
    assert "commercial_training_eligible" not in frozen["rights"]
    assert "redistributable_weights_eligible" not in frozen["rights"]
    assert frozen["counts"] == {"train": 2, "validation": 2, "test": 2}
    assert [row["id"] for row in frozen["rows"]] == sorted(row["id"] for row in rows)
    assert any("biological independence" in item.casefold() for item in frozen["warnings"])
    assert not any("exploratory" in item.casefold() for item in frozen["warnings"])
    assert not any("pseudo-label" in item.casefold() for item in frozen["warnings"])
    assert not any("missing" in item.casefold() for item in frozen["warnings"])

    body = {key: value for key, value in frozen.items() if key != "digest"}
    expected_digest = hashlib.sha256(
        json.dumps(
            body,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
            ensure_ascii=True,
        ).encode("ascii")
    ).hexdigest()
    assert frozen["digest"] == expected_digest

    # Mutating caller dictionaries after freezing does not affect frozen output.
    rows[0]["objects"] = 999
    rights["remote_training"] = False
    assert verify_split(frozen) is None

    for ensure_ascii in (False, True):
        reloaded = json.loads(json.dumps(frozen, ensure_ascii=ensure_ascii))
        assert verify_split(reloaded) is None
        assert reloaded["digest"] == frozen["digest"]

    summary = summarize_split(frozen)
    assert summary == {
        "schema": SCHEMA_VERSION,
        "digest": frozen["digest"],
        "exploratory": False,
        "rights": original_rights,
        "total_rows": 6,
        "counts": {"train": 2, "validation": 2, "test": 2},
        "foreground_counts": {"train": 1, "validation": 1, "test": 1},
        "negative_counts": {"train": 1, "validation": 1, "test": 1},
        "object_counts": {"train": 7, "validation": 4, "test": 12},
        "reviewed_counts": {"train": 2, "validation": 2, "test": 2},
        "teacher_counts": {"train": 0, "validation": 0, "test": 0},
        "group_counts": {"train": 1, "validation": 1, "test": 1},
        "source_counts": {"train": 1, "validation": 2, "test": 2},
        "warnings": frozen["warnings"],
    }


def test_exploratory_single_group_and_teacher_pseudo_label_warnings() -> None:
    single_group_rows = [
        _make_row(1, split="train", group="Plate 01 well A", reference="reviewed", objects=3),
        _make_row(
            2,
            split="train",
            group="Plate 01 well A",
            reference="reviewed",
            coverage="negative",
            objects=0,
        ),
    ]
    frozen_single = freeze_split(single_group_rows, exploratory=True, rights=_make_rights())
    assert verify_split(frozen_single) is None
    assert frozen_single["counts"] == {"train": 2, "validation": 0, "test": 0}
    joined_single = " ".join(frozen_single["warnings"]).casefold()
    assert "exploratory" in joined_single
    assert "validation and test" in joined_single
    assert "groups" in joined_single
    assert "biological independence" in joined_single
    assert "pseudo-label" not in joined_single

    teacher_rows = [
        _make_row(1, split="train", group="Historical group A", reference="teacher", objects=8),
        _make_row(
            2,
            split="validation",
            group="Historical group B",
            reference="teacher",
            objects=6,
        ),
    ]
    frozen_teacher = freeze_split(teacher_rows, exploratory=True, rights=_make_rights())
    assert verify_split(frozen_teacher) is None
    assert frozen_teacher["counts"] == {"train": 1, "validation": 1, "test": 0}
    joined_teacher = " ".join(frozen_teacher["warnings"]).casefold()
    assert "pseudo-label agreement" in joined_teacher
    assert "missing test" in joined_teacher
    assert "groups" in joined_teacher
    assert "biological independence" in joined_teacher


def test_non_exploratory_teacher_train_allowed_with_warning_but_teacher_test_rejected() -> None:
    distill_rows = [
        _make_row(1, split="train", group="Group A", reference="teacher", objects=9),
        _make_row(2, split="validation", group="Group B", reference="reviewed", objects=4),
        _make_row(3, split="test", group="Group C", reference="reviewed", objects=5),
    ]
    frozen = freeze_split(distill_rows, exploratory=False, rights=_make_rights())
    assert verify_split(frozen) is None
    assert any("pseudo-label agreement" in item.casefold() for item in frozen["warnings"])

    for exploratory in (False, True):
        bad_test_rows = [
            _make_row(1, split="train", group="Group A", reference="reviewed", objects=9),
            _make_row(2, split="validation", group="Group B", reference="reviewed", objects=4),
            _make_row(3, split="test", group="Group C", reference="teacher", objects=5),
        ]
        with pytest.raises(TrainingSplitError):
            freeze_split(bad_test_rows, exploratory=exploratory, rights=_make_rights())


def test_partition_and_foreground_requirements() -> None:
    # Even exploratory splits require at least 1 training foreground field.
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [_make_row(1, split="train", coverage="negative", objects=0)],
            exploratory=True,
            rights=_make_rights(),
        )
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [_make_row(1, split="validation", coverage="complete", objects=3)],
            exploratory=True,
            rights=_make_rights(),
        )

    # Non-exploratory requires validation and test, each with foreground, in separate groups.
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [
                _make_row(1, split="train", group="Group A"),
                _make_row(2, split="validation", group="Group B"),
            ],
            exploratory=False,
            rights=_make_rights(),
        )
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [
                _make_row(1, split="train", group="Group A"),
                _make_row(2, split="test", group="Group C"),
            ],
            exploratory=False,
            rights=_make_rights(),
        )
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [
                _make_row(1, split="train", group="Group A"),
                _make_row(
                    2,
                    split="validation",
                    group="Group B",
                    coverage="negative",
                    objects=0,
                ),
                _make_row(3, split="test", group="Group C"),
            ],
            exploratory=False,
            rights=_make_rights(),
        )
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [
                _make_row(1, split="train", group="Group A"),
                _make_row(2, split="validation", group="Group B"),
                _make_row(3, split="test", group="Group C", coverage="negative", objects=0),
            ],
            exploratory=False,
            rights=_make_rights(),
        )


def test_row_count_dimension_area_object_and_text_length_bounds() -> None:
    rights_max_basis = _make_rights(basis="B" * MAX_BASIS_LENGTH)
    min_dim_row = _make_row(
        1,
        group="G" * MAX_GROUP_LENGTH,
        height=MIN_DIMENSION,
        width=MIN_DIMENSION,
        objects=1,
    )
    max_area_square = _make_row(2, height=8192, width=8192, objects=MAX_OBJECTS)
    max_area_tall = _make_row(3, height=MAX_DIMENSION, width=1024, objects=2)
    assert MAX_DIMENSION * 1024 == MAX_AREA
    frozen = freeze_split(
        [min_dim_row, max_area_square, max_area_tall],
        exploratory=True,
        rights=rights_max_basis,
    )
    assert verify_split(frozen) is None

    # 0 rows and 4097 rows fail; 4096 rows succeed.
    with pytest.raises(TrainingSplitError):
        freeze_split([], exploratory=True, rights=_make_rights())

    max_rows = [_make_row(i, split="train", group="Bulk group") for i in range(MAX_ROWS)]
    frozen_max = freeze_split(max_rows, exploratory=True, rights=_make_rights())
    assert frozen_max["counts"] == {"train": MAX_ROWS, "validation": 0, "test": 0}

    with pytest.raises(TrainingSplitError):
        freeze_split(
            [*max_rows, _make_row(MAX_ROWS + 1, split="train", group="Bulk group")],
            exploratory=True,
            rights=_make_rights(),
        )

    # Dimension and area failures.
    for height, width in (
        (MIN_DIMENSION - 1, MIN_DIMENSION),
        (MIN_DIMENSION, MIN_DIMENSION - 1),
        (MAX_DIMENSION + 1, MIN_DIMENSION),
        (MIN_DIMENSION, MAX_DIMENSION + 1),
        (8192, 8193),
        (MAX_DIMENSION, 1025),
    ):
        with pytest.raises(TrainingSplitError):
            freeze_split(
                [_make_row(1, height=height, width=width)],
                exploratory=True,
                rights=_make_rights(),
            )

    # Coverage / objects coupling and bounds.
    for coverage, objects in (
        ("complete", 0),
        ("complete", -1),
        ("complete", MAX_OBJECTS + 1),
        ("negative", 1),
        ("negative", -1),
    ):
        with pytest.raises(TrainingSplitError):
            freeze_split(
                [_make_row(1, coverage=coverage, objects=objects)],
                exploratory=True,
                rights=_make_rights(),
            )

    # Group and basis length violations.
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [_make_row(1, group="")],
            exploratory=True,
            rights=_make_rights(),
        )
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [_make_row(1, group="G" * (MAX_GROUP_LENGTH + 1))],
            exploratory=True,
            rights=_make_rights(),
        )
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [_make_row(1)],
            exploratory=True,
            rights=_make_rights(basis=""),
        )
    with pytest.raises(TrainingSplitError):
        freeze_split(
            [_make_row(1)],
            exploratory=True,
            rights=_make_rights(basis="B" * (MAX_BASIS_LENGTH + 1)),
        )


def test_uniqueness_and_cross_partition_leak_detection() -> None:
    # Duplicate row id, image_sha256, or revision_hash even within the same split must fail.
    for duplicate_key in ("id", "image_sha256", "revision_hash"):
        r1 = _make_row(1, split="train", group="Plate 01")
        r2 = _make_row(2, split="train", group="Plate 01", **{duplicate_key: r1[duplicate_key]})
        with pytest.raises(TrainingSplitError):
            freeze_split([r1, r2], exploratory=True, rights=_make_rights())

    # Same nonempty labels_sha256 within the SAME split is permitted if crops/revisions differ.
    shared_fg_labels = _sha256("identical-fg-mask")
    same_split_fg = freeze_split(
        [
            _make_row(1, split="train", group="Plate 01", labels_sha256=shared_fg_labels),
            _make_row(2, split="train", group="Plate 01", labels_sha256=shared_fg_labels),
        ],
        exploratory=True,
        rights=_make_rights(),
    )
    assert verify_split(same_split_fg) is None

    # Nonempty labels_sha256 crossing partitions must fail.
    base = _valid_three_group_rows()
    base[2]["labels_sha256"] = base[0]["labels_sha256"]
    with pytest.raises(TrainingSplitError):
        freeze_split(base, exploratory=False, rights=_make_rights())

    # Disguising a nonempty label hash as negative in another split (or same split) must fail.
    disguised = _valid_three_group_rows()
    disguised.append(
        _make_row(
            4,
            split="test",
            group="Plate 03 well C",
            coverage="negative",
            objects=0,
            labels_sha256=disguised[0]["labels_sha256"],
        )
    )
    with pytest.raises(TrainingSplitError):
        freeze_split(disguised, exploratory=False, rights=_make_rights())

    # Same source_id with conflicting source_sha256 within one split must fail.
    r1 = _make_row(1, split="train", group="Plate 01")
    r2 = _make_row(2, split="train", group="Plate 01", source_id=r1["source_id"])
    with pytest.raises(TrainingSplitError):
        freeze_split([r1, r2], exploratory=True, rights=_make_rights())

    # Source ID or source file SHA-256 crossing partitions must fail.
    leaked_source_id = _valid_three_group_rows()
    leaked_source_id[1]["source_id"] = leaked_source_id[0]["source_id"]
    leaked_source_id[1]["source_sha256"] = leaked_source_id[0]["source_sha256"]
    with pytest.raises(TrainingSplitError):
        freeze_split(leaked_source_id, exploratory=False, rights=_make_rights())

    leaked_source_sha = _valid_three_group_rows()
    leaked_source_sha[2]["source_sha256"] = leaked_source_sha[0]["source_sha256"]
    with pytest.raises(TrainingSplitError):
        freeze_split(leaked_source_sha, exploratory=False, rights=_make_rights())


@pytest.mark.parametrize(
    ("train_group", "other_group"),
    [
        ("Plate 02 well A", "Plate 02 well A"),
        ("Plate 02 well A", "plate 02 well a"),
        ("Plate 02 well A", "PLATE  02   WELL  A"),
        ("Plate 02 well A", " Plate 02 well A "),
        ("Plate 02 well A", "Plate\u00a002 well A"),
        ("Plate 02 (10 \u00b5m)", "plate 02 (10 \u03bcm)"),
        ("Plate 02", "\uff30\uff4c\uff41\uff54\uff45 \uff10\uff12"),
    ],
)
def test_rejects_group_leaks_and_normalization_conflicts_across_splits(
    train_group: str,
    other_group: str,
) -> None:
    rows = [
        _make_row(1, split="train", group=train_group),
        _make_row(2, split="validation", group=other_group),
        _make_row(3, split="test", group="Distinct test group"),
    ]
    with pytest.raises(TrainingSplitError):
        freeze_split(rows, exploratory=False, rights=_make_rights())


def test_rejects_type_bool_numeric_confusions_unknown_keys_and_bad_hashes() -> None:
    class SubInt(IntEnum):
        FIVE = 5

    class SubStr(str):
        pass

    class SubDict(dict):  # type: ignore[type-arg]
        pass

    rows = _valid_three_group_rows()

    for bad_exploratory in (1, 0, 1.0, "false", None):
        with pytest.raises(TrainingSplitError):
            freeze_split(rows, exploratory=bad_exploratory, rights=_make_rights())  # type: ignore[arg-type]

    for bad_rights in (
        _make_rights(private_training=False),
        _make_rights(private_training=1),
        _make_rights(remote_training=0),
        _make_rights(export_weights=1),
        _make_rights(commercial_training_eligible=True),
        _make_rights(redistributable_weights_eligible=True),
        {k: v for k, v in _make_rights().items() if k != "basis"},
        SubDict(_make_rights()),
        {SubStr(k): v for k, v in _make_rights().items()},
    ):
        with pytest.raises(TrainingSplitError):
            freeze_split(rows, exploratory=False, rights=bad_rights)

    for int_field, bad_val in (
        ("objects", True),
        ("objects", False),
        ("objects", 5.0),
        ("objects", SubInt.FIVE),
        ("height", True),
        ("height", 256.0),
        ("height", float("nan")),
        ("width", False),
        ("width", 256.0),
        ("width", float("inf")),
    ):
        with pytest.raises(TrainingSplitError):
            freeze_split(
                [_make_row(1, **{int_field: bad_val})],
                exploratory=True,
                rights=_make_rights(),
            )

    # Unknown, missing, or subclass row keys / row container.
    extra_row = _make_row(1)
    extra_row["extra"] = 1
    missing_row = _make_row(1)
    missing_row.pop("labels_sha256")
    substr_key_row = {SubStr(k): v for k, v in _make_row(1).items()}
    for bad_row in (extra_row, missing_row, substr_key_row, SubDict(_make_row(1)), "not-a-row"):
        with pytest.raises(TrainingSplitError):
            freeze_split([bad_row], exploratory=True, rights=_make_rights())  # type: ignore[list-item]

    # Enum fields.
    for field, bad_enum in (
        ("split", "quarantine"),
        ("split", "unassigned"),
        ("split", "val"),
        ("reference", "pseudo"),
        ("reference", "human"),
        ("coverage", "partial"),
        ("coverage", "empty"),
    ):
        with pytest.raises(TrainingSplitError):
            freeze_split(
                [_make_row(1, **{field: bad_enum})],
                exploratory=True,
                rights=_make_rights(),
            )

    # Hex32 and SHA-256 strictness (lowercase hex, exact length, no trailing newline).
    for id_field in ("id", "source_id"):
        for bad_id in ("A" * 32, "a" * 31, "a" * 33, "g" * 32, "a" * 32 + "\n", 123):
            with pytest.raises(TrainingSplitError):
                freeze_split(
                    [_make_row(1, **{id_field: bad_id})],
                    exploratory=True,
                    rights=_make_rights(),
                )

    for sha_field in ("source_sha256", "revision_hash", "image_sha256", "labels_sha256"):
        for bad_sha in ("A" * 64, "a" * 63, "a" * 65, "g" * 64, "a" * 64 + "\n", None):
            with pytest.raises(TrainingSplitError):
                freeze_split(
                    [_make_row(1, **{sha_field: bad_sha})],
                    exploratory=True,
                    rights=_make_rights(),
                )


@pytest.mark.parametrize(
    "bad_group",
    [
        "   ",
        "...",
        "---",
        "NaN",
        "nan",
        "+nan",
        "-nan",
        "inf",
        "+inf",
        "-inf",
        "Infinity",
        "-Infinity",
        float("nan"),
        float("inf"),
        "/Volumes/Example/Private/Inputs/canary_secret_patient.tif",
        "raw/canary_secret_batch_01",
        "..\\canary_secret\\well_a",
        "./canary_secret",
        "..",
        ".",
        "~/canary_secret",
        "C:\\Users\\canary_secret\\plate.tif",
        "C:canary_secret",
        "file:///Volumes/canary_secret",
        "https://example.org/canary_secret",
        "\uff0fVolumes\uff0fcanary_secret",
        "Plate 01\u2215canary_secret",
        "canary_secret.ome.tif",
        "canary_secret.sqlite",
        "Plate 01\ncanary_secret",
        "Plate 01\rcanary_secret",
        "Plate 01\tcanary_secret",
        "Plate 01\x00canary_secret",
        "Plate \u202ecanary_secret",
        "Plate \u200bcanary_secret",
        "Plate \ud800canary_secret",
        "=CMD('canary_secret')",
        "@SUM(canary_secret)",
        "<script>canary_secret</script>",
        "`canary_secret`",
        "$(canary_secret)",
        "${canary_secret}",
        "$CANARY_SECRET_HOME",
        "%CANARY_SECRET_PROFILE%",
    ],
)
def test_rejects_malicious_or_nonfinite_groups_generically_without_echo(bad_group: Any) -> None:
    row = _make_row(1, group=bad_group)
    with pytest.raises(TrainingSplitError) as exc_info:
        freeze_split([row], exploratory=True, rights=_make_rights())
    formatted = "".join(
        traceback.format_exception(type(exc_info.value), exc_info.value, exc_info.tb)
    )
    exc_only = "".join(traceback.format_exception_only(type(exc_info.value), exc_info.value))
    assert "canary_secret" not in str(exc_info.value).casefold()
    assert "canary_secret" not in formatted.casefold()
    assert "/volumes/example" not in formatted.casefold()
    assert "/volumes" not in exc_only.casefold()


@pytest.mark.parametrize(
    "bad_basis",
    [
        "   ",
        "/Volumes/Example/Private/Inputs/canary_secret",
        "Authorized for /Volumes/Example/canary_secret on 2026-12-13",
        "raw/canary_secret",
        "../canary_secret",
        "~/canary_secret",
        "C:\\canary_secret\\study",
        "C:canary_secret",
        "file:///canary_secret",
        "ssh://cluster/canary_secret",
        "Approved canary_secret.tif for training.",
        "Approved\ncanary_secret",
        "Approved\u202ecanary_secret",
        "Approved\ud800canary_secret",
        "=canary_secret",
        "<canary_secret>",
        "$CANARY_SECRET",
        "%CANARY_SECRET%",
    ],
)
def test_rejects_malicious_rights_basis_generically_without_echo(bad_basis: str) -> None:
    malicious_row = _make_row(1)
    with pytest.raises(TrainingSplitError) as exc_info:
        freeze_split(
            [malicious_row],
            exploratory=True,
            rights=_make_rights(basis=bad_basis),
        )
    formatted = "".join(
        traceback.format_exception(type(exc_info.value), exc_info.value, exc_info.tb)
    )
    exc_only = "".join(traceback.format_exception_only(type(exc_info.value), exc_info.value))
    assert "canary_secret" not in str(exc_info.value).casefold()
    assert "canary_secret" not in formatted.casefold()
    assert "/volumes/example" not in formatted.casefold()
    assert "/volumes" not in exc_only.casefold()


def test_unknown_key_with_secret_path_does_not_echo_key() -> None:
    malicious_row = _make_row(1)
    malicious_row["/Volumes/Example/Private/Inputs/canary_secret_key"] = "1"
    with pytest.raises(TrainingSplitError) as exc_info:
        freeze_split([malicious_row], exploratory=True, rights=_make_rights())
    assert "canary_secret" not in str(exc_info.value).casefold()
    assert "/volumes" not in str(exc_info.value).casefold()


def test_verify_split_and_summarize_split_reject_tampering_and_type_confusions() -> None:
    frozen = freeze_split(
        [
            _make_row(1, split="train", group="Plate 01"),
            _make_row(2, split="train", group="Plate 01"),
        ],
        exploratory=True,
        rights=_make_rights(),
    )
    assert frozen["counts"] == {"train": 2, "validation": 0, "test": 0}

    # 1. Flipped digest nibble.
    bad_digest = copy.deepcopy(frozen)
    last_char = "0" if frozen["digest"][-1] != "0" else "1"
    bad_digest["digest"] = frozen["digest"][:-1] + last_char
    with pytest.raises(TrainingSplitError):
        verify_split(bad_digest)
    with pytest.raises(TrainingSplitError):
        summarize_split(bad_digest)

    # 2. Unsorted rows, both with original digest and with recomputed digest over unsorted rows.
    unsorted_keep_digest = copy.deepcopy(frozen)
    unsorted_keep_digest["rows"] = list(reversed(frozen["rows"]))
    assert unsorted_keep_digest["rows"] != frozen["rows"]
    with pytest.raises(TrainingSplitError):
        verify_split(unsorted_keep_digest)

    unsorted_rehashed = copy.deepcopy(unsorted_keep_digest)
    body = {k: v for k, v in unsorted_rehashed.items() if k != "digest"}
    unsorted_rehashed["digest"] = hashlib.sha256(
        json.dumps(
            body,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
            ensure_ascii=True,
        ).encode("ascii")
    ).hexdigest()
    with pytest.raises(TrainingSplitError):
        verify_split(unsorted_rehashed)

    # 3. Bool / float confusion in counts (e.g., False == 0 or True == 1 in Python dict ==).
    single_frozen = freeze_split(
        [_make_row(1, split="train", group="Plate 01")],
        exploratory=True,
        rights=_make_rights(),
    )
    bool_in_train_count = copy.deepcopy(single_frozen)
    bool_in_train_count["counts"]["train"] = True
    with pytest.raises(TrainingSplitError):
        verify_split(bool_in_train_count)

    bool_in_zero_count = copy.deepcopy(single_frozen)
    bool_in_zero_count["counts"]["test"] = False
    with pytest.raises(TrainingSplitError):
        verify_split(bool_in_zero_count)

    float_in_count = copy.deepcopy(single_frozen)
    float_in_count["counts"]["train"] = 1.0  # type: ignore[assignment]
    with pytest.raises(TrainingSplitError):
        verify_split(float_in_count)

    missing_zero_partition = copy.deepcopy(single_frozen)
    missing_zero_partition["counts"].pop("test")
    with pytest.raises(TrainingSplitError):
        verify_split(missing_zero_partition)

    # 4. Tampered warnings, schema, or extra top-level keys.
    bad_warnings = copy.deepcopy(frozen)
    bad_warnings["warnings"] = []
    with pytest.raises(TrainingSplitError):
        verify_split(bad_warnings)

    bad_schema = copy.deepcopy(frozen)
    bad_schema["schema"] = "loci.training-split/v0"
    with pytest.raises(TrainingSplitError):
        verify_split(bad_schema)

    extra_top = copy.deepcopy(frozen)
    extra_top["extra"] = True
    with pytest.raises(TrainingSplitError):
        verify_split(extra_top)
