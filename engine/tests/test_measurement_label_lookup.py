"""Bounded lookups preserve measurement rows and full-width label identities."""

import numpy as np
import pytest

from loci_engine.quantitative import MAX_OBJECTS, Geometry, measure_objects


@pytest.mark.parametrize("dtype", ["u1", "i2", ">u4", "u8", ">i8"])
@pytest.mark.parametrize("with_background", [True, False])
def test_bounded_and_sparse_label_ids_preserve_every_measurement(dtype, with_background):
    dense = np.zeros((3, 4, 5), dtype=dtype)
    dense[:, 0, ::2] = 3
    dense[1:, 1:3, 1:3] = 11
    if not with_background:
        dense[dense == 0] = 3
    sparse = np.zeros(dense.shape, dtype=">u8")
    sparse_ids = {3: 2**63 + 9, 11: 2**64 - 1}
    for dense_id, sparse_id in sparse_ids.items():
        sparse[dense == dense_id] = sparse_id
    raw = np.linspace(-15.5, 23.5, dense.size, dtype=np.float32).reshape(dense.shape)
    geometry = Geometry(
        "ZYX",
        ((2, 0.3, 0, 1.5), (0.2, 3, -0.1, 2), (0, 0.1, 5, -4), (0, 0, 0, 1)),
        "um",
        "LPS",
    )
    channels = {"signal": raw[:, ::-1, :]}
    expected = measure_objects(dense[:, ::-1, :], geometry, channels)
    assert [row["label"] for row in expected] == [3, 11]
    assert [row["voxel_count"] for row in expected] == [
        9 if with_background else dense.size - 8,
        8,
    ]
    for row in expected:
        row["label"] = sparse_ids[row["label"]]
    assert measure_objects(sparse[:, ::-1, :], geometry, channels) == expected


@pytest.mark.parametrize("has_background", [True, False])
def test_measurement_object_limit_counts_objects_only(has_background):
    ids = np.arange(0 if has_background else 1, MAX_OBJECTS + 2, dtype=np.uint32)[None, :]
    with pytest.raises(ValueError, match="Too many objects for this bounded measurement"):
        measure_objects(ids, Geometry.diagonal((1, 1)))


def test_empty_measurement_still_validates_channels():
    labels = np.zeros((4, 5), np.uint32)
    geometry = Geometry.diagonal((1, 1))
    assert measure_objects(labels, geometry) == []
    with pytest.raises(ValueError, match="Measurement channel shape disagrees"):
        measure_objects(labels, geometry, {"signal": np.ones((3, 5), np.uint16)})
