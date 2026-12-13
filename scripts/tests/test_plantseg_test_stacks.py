"""Analytic, offline checks independent of the optional PlantSeg runtime."""

import math

import numpy as np
import pytest

from scripts.qa.plantseg_test_stacks import compare, evaluate


def test_exact_threshold_and_unequal_face_weights():
    reference = np.array([[[0, 1]], [[0, 1]]])
    prediction = np.array([[[0, 7]], [[0, 0]]], dtype=np.uint32)
    result = compare(prediction, reference)
    assert result["matched"] == 1
    assert result["disagreeing_voxels_after_matching"] == 1
    assert result["object_f1"] == 1
    # One coincident X face. The remaining X and Z faces are half a step apart on both axes.
    distance = math.hypot(0.235 / 2, 0.150 / 2)
    expected = distance * (0.03525 + 0.0225) / (3 * 0.03525 + 0.0225)
    assert result["symmetric_area_weighted_face_distance_um"] == pytest.approx(expected)
    assert result["human_corrections"] is None


@pytest.mark.parametrize(("axis", "spacing"), [(0, 0.235), (1, 0.15), (2, 0.15)])
def test_shifted_cell_interface_without_visible_background(axis, spacing):
    reference = np.arange(4).reshape(4, 1, 1)
    prediction = np.where(reference < 3, 2**32 - 1, 998).astype(np.uint32)
    reference = np.where(reference < 2, 5, 7)
    result = compare(prediction.swapaxes(0, axis), reference.swapaxes(0, axis))
    assert result["symmetric_area_weighted_face_distance_um"] == pytest.approx(spacing)
    assert result["matched"] == result["reference_on_crop_face"] == 2
    assert result["disagreeing_voxels_after_matching"] == 1


def test_split_cannot_double_count_a_reference_and_ignore_does_not_create_faces():
    result = compare(
        np.array([[[9, 10, 11]]], dtype=np.uint32), np.array([[[1, 1, -1]]])
    )
    assert result["ignored_voxels"] == 1
    assert result["predicted_ids"] == 2
    assert result["matched"] == result["unmatched_prediction"] == 1
    assert result["object_f1"] == pytest.approx(2 / 3)
    assert result["symmetric_area_weighted_face_distance_um"] is None


def test_no_matches_and_undefined_values_stay_distinct():
    empty = np.zeros((1, 1, 2), dtype=np.uint32)
    assert compare(empty, empty)["object_f1"] is None
    assert compare(empty, empty + 1)["object_f1"] == 0
    with pytest.raises(ValueError, match="No annotated"):
        compare(empty, np.full(empty.shape, -1))
    with pytest.raises(ValueError, match="integer ZYX"):
        compare(empty, np.full(empty.shape, -2))


def test_refuse_unknown_bytes_before_opening_hdf5(tmp_path):
    path = tmp_path / "N_511_final_crop_ds2.h5"
    path.write_bytes(b"changed")
    with pytest.raises(ValueError, match="changed test stack"):
        evaluate(path, b"")
