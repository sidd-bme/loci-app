"""Study-local ancestry and origin checks independent of optional ML workers."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from test_research_vendor import _derivation
from test_training_splits import _make_row

from loci_engine import training_dataset as ds
from loci_engine import training_runs as runs
from loci_engine.training_exposure import AcquisitionIndex, check_parent
from loci_engine.training_holdout import _cohort


def test_converted_series_and_original_share_one_test_cohort():
    left = _make_row(1, group="Left", split="train")
    right = _make_row(2, group="Right", split="validation")
    original = _make_row(3, group="Unrelated name", split="test", source_sha256="a" * 64)
    sources = {
        r["source_id"]: {
            "sha256": r["source_sha256"],
            "metadata": None,
            "derivation": _derivation(r["source_sha256"]),
        }
        for r in (left, right)
    }
    sources[original["source_id"]] = {"sha256": original["source_sha256"]}
    project = SimpleNamespace(source=sources.__getitem__, documents=lambda kind: [])
    with pytest.raises(ValueError, match="one partition"):
        ds._check_partition_history(project, {"rows": [left, right]})
    with pytest.raises(ValueError, match="sealed test"):
        ds._check_partition_history(project, {"rows": [left, original]})
    assert set(_cohort(project, [left])) & set(_cohort(project, [right])) == set(
        _cohort(project, [left])
    ) & set(_cohort(project, [original]))
    assert len(set(_cohort(project, [left])) & set(_cohort(project, [right]))) == 1
    assert AcquisitionIndex(project).image(left) & AcquisitionIndex(project).image(right) == {
        ("source_sha256", original["source_sha256"])
    }
    sources[left["source_id"]]["derivation"]["receipt"]["source_sha256"] = "f" * 64
    with pytest.raises(ValueError):
        AcquisitionIndex(project).image(left)


def test_ancestry_reaches_a_reimported_grandparent_by_digest(monkeypatch):
    a = _make_row(10, group="Original")
    b = _make_row(11, group="Second")
    valid = _make_row(12, group="New", split="validation")
    all_sources = {r["source_id"]: {"sha256": r["source_sha256"]} for r in (a, b, valid)}
    data = [{"split": {"digest": key * 64, "rows": [row]}} for key, row in (("1", a), ("2", b))]

    def record(weights, parent, split):
        return {
            "data": ds.seal(
                {
                    "schema": runs.MODEL_SCHEMA,
                    "origin": "import",
                    "card": {
                        "weights_sha256": weights * 64,
                        "parent_sha256": parent * 64 if parent else None,
                        "split_sha256": split * 64,
                    },
                }
            )
        }

    docs = [record("b", "a", "2"), record("a", None, "1")]
    project = SimpleNamespace(
        source=all_sources.__getitem__, documents=lambda kind: docs if kind == runs.MODEL else data
    )
    # This unit exercises graph traversal with already verified rows.
    monkeypatch.setattr(ds, "verify_dataset", lambda item: item)
    selected = docs[0]["data"]["card"]
    check_parent(project, selected, {"rows": [valid]})
    for key, value in (
        ("group", "ORIGINAL"),
        ("revision_hash", a["revision_hash"]),
        ("image_sha256", a["image_sha256"]),
        ("labels_sha256", a["labels_sha256"]),
    ):
        with pytest.raises(ValueError, match="parent model"):
            check_parent(project, selected, {"rows": [{**valid, key: value}]})
    with pytest.raises(ValueError, match="fingerprint"):
        check_parent(project, selected, {"rows": [{**valid, "source_sha256": "0" * 64}]})
