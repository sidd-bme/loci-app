"""Private developer scorer and shipped annotation kernel must agree on common fields."""

from pathlib import Path

import numpy as np
import pytest


@pytest.mark.parametrize(
    ("reference", "prediction"),
    [
        pytest.param([1] * 8 + [2], [1] * 7 + [2, 1], id="cardinality"),
        pytest.param([2**32 - 1, 0, 7, 2**32 - 1], [5, 0, 14, 5], id="sparse"),
        pytest.param([4, 1, 4, 1], [9, 9, 3, 3], id="tie"),
        pytest.param([0], [0], id="both-empty"),
        pytest.param([0], [1], id="no-reference"),
        pytest.param([1], [0], id="no-prediction"),
        pytest.param([1, 1, 0, 0, 2], [5, 0, 0, 7, 2], id="partial"),
    ],
)
def test_developer_agreement_matches_engine(monkeypatch, reference, prediction):
    root = Path(__file__).resolve().parents[2]
    for package in ("engine", "modeling"):
        monkeypatch.syspath_prepend(str(root / package / "src"))
    from loci_engine.annotation_evaluation import compare_labels
    from loci_modeling.instance_agreement import score_instances

    inputs = np.array([reference], np.uint32), np.array([prediction], np.uint32)
    thresholds = [0.1, 0.125, 1 / 3, 0.5, 0.75, 1]
    expected = compare_labels(
        *inputs, semantics="instances", iou_thresholds=thresholds, working_bytes=1024**2
    )
    actual = score_instances(*inputs, iou_thresholds=thresholds, working_bytes=1024**2)
    assert expected.pop("schema") == "loci.annotation-agreement-kernel/v1"
    assert actual.pop("schema") == "loci.instance-agreement/v1"
    for score in actual["instances"]["scores"]:
        score.pop("object_jaccard")
        score["undefined_reasons"].pop("object_jaccard", None)
    assert actual == expected
