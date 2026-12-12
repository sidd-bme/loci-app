"""Six-connected component IDs must match the prior monolithic SciPy path exactly."""

import numpy as np
import pytest
from scipy import ndimage as ndi

from loci_engine import volume_components
from loci_engine.quantitative import Geometry, segment_scalar


def _reference(mask):
    return ndi.label(mask, structure=ndi.generate_binary_structure(3, 1))[0]


@pytest.mark.parametrize("depth", [1, 2, 4, 7, 8, 11])
def test_exact_raster_identity_across_partitions(depth):
    rng = np.random.default_rng(506)
    for density in (0.0, 0.08, 0.31, 0.72, 1.0):
        mask = rng.uniform(size=(19, 15, 23)) < density
        for view in (mask, np.asfortranarray(mask), mask[::-1, ::2, ::-1], mask[:, :1, :1]):
            before = view.copy()
            expected = _reference(view)
            result = volume_components._label_slabs(view, depth)
            np.testing.assert_array_equal(result, expected, strict=True)
            np.testing.assert_array_equal(view, before)


def test_late_bridge_joins_earlier_ids_without_reordering_unrelated_objects():
    mask = np.zeros((16, 8, 10), dtype=bool)
    mask[:, 1, (1, 3, 5, 7)] = True
    mask[:, 4, 2] = True
    # Merge from right to left after all five provisional IDs are assigned.
    mask[5, 1, 6] = mask[9, 1, 4] = mask[14, 1, 2] = True
    mask[15, 6, 1] = True
    expected = _reference(mask)
    for depth in (1, 3, 4, 8):
        labels = volume_components._label_slabs(mask, depth)
        np.testing.assert_array_equal(labels, expected)
        assert labels[0, 1, 7] == labels[0, 1, 1] == 1
        assert labels[0, 4, 2] == 2
        assert labels[15, 6, 1] == 3


@pytest.mark.parametrize("polarity", ["bright", "dark"])
def test_global_size_and_border_filters_after_seam_stitching(monkeypatch, polarity):
    mask = np.zeros((17, 256, 256), dtype=bool)
    mask[2:5, 70, 10] = True  # too small
    mask[3:, 80, 80] = True  # spans all slabs but reaches final exterior plane
    mask[4:12, 10, 10] = True  # each local half is too small in isolation
    mask[7:10, 40:44, 4] = True
    # Only diagonally adjacent over the first seam. Both remain distinct.
    mask[7, 50:60, 60] = True
    mask[8, 50:60, 61] = True
    expected = np.zeros(mask.shape, dtype=np.uint32)
    expected[4:12, 10, 10] = 1
    expected[7:10, 40:44, 4] = 2
    expected[7, 50:60, 60] = 3
    expected[8, 50:60, 61] = 4
    calls = []
    original = ndi.label

    def record(image, *args, **kwargs):
        calls.append(image.shape)
        return original(image, *args, **kwargs)

    monkeypatch.setattr(ndi, "label", record)
    raw = (mask if polarity == "bright" else ~mask).astype(np.uint16)
    labels, metadata = segment_scalar(
        raw,
        Geometry.diagonal((4, 1, 0.5), "um"),
        {"threshold": 0.5, "min_size": 16, "exclude_border": True, "polarity": polarity},
    )
    assert calls == [(8, 256, 256), (8, 256, 256), (1, 256, 256)]
    assert metadata["count"] == 4
    assert metadata["size_unit"] == "um^3"
    assert metadata["connectivity"] == 1
    np.testing.assert_array_equal(labels, expected, strict=True)


def test_large_plane_split_at_multiple_work_blocks():
    # 1024 × 1024 XY limits slab depth to two. Include a foreground seam
    # on either side of an internal 65,536-element work boundary.
    mask = np.zeros((3, 1024, 1024), dtype=bool)
    mask[:, 63:65, 800] = True
    mask[1:, -1, -1] = True
    mask[2, 0, 0] = True
    np.testing.assert_array_equal(volume_components.label_components(mask), _reference(mask))


def test_provisional_limit_does_not_reject_a_single_late_join(monkeypatch):
    mask = np.zeros((5, 3, 5), dtype=bool)
    mask[:, 1, ::2] = True
    mask[-1, 1] = True
    monkeypatch.setattr(volume_components, "MAX_PROVISIONAL", 2)
    monkeypatch.setattr(
        volume_components, "_stitch", lambda *_: pytest.fail("unbounded provisional table")
    )
    labels = volume_components._label_slabs(mask, 2)
    assert labels.max() == 1
    np.testing.assert_array_equal(labels, _reference(mask))


def test_memory_guard_small_mask_and_watershed_paths_are_unchanged(monkeypatch):
    monkeypatch.setattr(
        volume_components, "_label_slabs", lambda *_: pytest.fail("unexpected slab path")
    )
    small = np.zeros((4, 8, 10), dtype=np.uint8)
    geometry = Geometry.diagonal((1, 1, 1))
    small[:, 2:4, 3:5] = 1
    labels, _ = segment_scalar(small, geometry, {"threshold": 0.5})
    np.testing.assert_array_equal(labels, _reference(small))
    thin = np.ones((2**18, 2, 2), dtype=bool)
    assert np.all(volume_components.label_components(thin) == 1)
    big = np.zeros((16, 256, 256), dtype=np.uint8)
    with pytest.raises(ValueError, match="working-memory"):
        segment_scalar(big, geometry, {"threshold": 0.5}, working_bytes=big.size * 96 - 1)
    _, record = segment_scalar(big, geometry, {"threshold": 0.5, "method": "watershed"})
    assert record["count"] == 0 and record["method"] == "watershed"
