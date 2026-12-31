"""Exact decoder geometry and workspace lifetimes on the CPU path."""

from __future__ import annotations

import weakref

import numpy as np
import pytest
from scipy import ndimage as ndi
from skimage import segmentation

from loci_engine import training_pixels as pixels


def _full_distance(mask):
    return ndi.distance_transform_edt(np.pad(mask, 1))[1:-1, 1:-1].astype(np.float32)


@pytest.mark.parametrize("shape", [(1, 1), (1, 519), (521, 1), (256, 256), (517, 773)])
def test_distance_matches_full_grid_including_frame_and_ties(shape):
    # With no holes, the nearest background can be several blocks away.
    # Off-axis holes exercise irrational distances and equidistant choices.
    filled = np.ones(shape, bool)
    holes = filled.copy()
    holes[17::87, 23::119] = False
    for field in (filled, holes):
        field = field[::-1, ::-1]
        field.flags.writeable = False
        actual = pixels._foreground_distance(field)
        np.testing.assert_array_equal(actual, _full_distance(field), strict=True)


def test_distance_requests_only_global_indices_and_bounds_coordinate_scratch(monkeypatch):
    mask = np.ones((513, 519), bool)
    expected = _full_distance(mask)
    transform = ndi.distance_transform_edt
    indices = np.indices
    calls = []

    def features(padded, *, return_distances, return_indices):
        calls.append(padded.shape)
        assert return_indices and not return_distances
        return transform(padded, return_distances=False, return_indices=True)

    def bounded_indices(shape, **kwargs):
        assert max(shape) <= 256
        return indices(shape, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(ndi, "distance_transform_edt", features)
        patch.setattr(np, "indices", bounded_indices)
        actual = pixels._foreground_distance(mask)
    assert calls == [(515, 521)]
    np.testing.assert_array_equal(actual, expected, strict=True)


@pytest.mark.parametrize("factor", [1, 2, 4])
def test_exact_ids_across_block_edges_and_odd_native_crops(factor, monkeypatch):
    height, width = 269, 525
    shape = ((height - 1) * factor + 1, (width - 1) * factor + 1)
    config = dict(downsample=factor, diameter_px=16 * factor, min_area_px=1)
    # Two equally high lobes share a centre line across x=256. Include
    # foreground exactly at the cutoff and an island at the final corner.
    y, x = np.ogrid[:height, :width]
    body = (y - 128) ** 2 + (np.abs(x - 256) - 24) ** 2 <= 29**2
    body[-17:, -17:] = True
    paired = np.zeros((8, height, width), np.float32)
    logits = paired[4:, :, ::-1]
    logits[0] = np.where(body, 0, -1)
    paired.flags.writeable = logits.flags.writeable = False
    before = pixels.pixel_hash(paired)
    actual = pixels.decode(logits, config, shape)
    with monkeypatch.context() as patch:
        patch.setattr(pixels, "_foreground_distance", _full_distance)
        reference = pixels.decode(logits, config, shape)
    np.testing.assert_array_equal(actual, reference, strict=True)
    assert actual.shape == shape and actual.dtype == np.uint32
    assert actual[128 * factor, 232 * factor] == 1
    assert actual[128 * factor, 280 * factor] == 2
    assert actual[-1, -1] == 3
    assert pixels.pixel_hash(paired) == before


def test_infer_releases_full_grids_between_stages(monkeypatch):
    # Check ownership directly, independent of allocator caches and RSS noise.
    refs = {}
    normalize = pixels.normalize
    gaussian = ndi.gaussian_filter
    distance = pixels._foreground_distance
    watershed = segmentation.watershed

    def track_plane(*args):
        plane = normalize(*args)
        refs["plane"] = weakref.ref(plane)
        return plane

    def track_votes(votes, sigma):
        assert refs["plane"]() is None
        refs["votes"] = weakref.ref(votes)
        return gaussian(votes, sigma)

    def track_distance(mask):
        assert refs["votes"]() is None
        result = distance(mask)
        refs["distance"] = weakref.ref(result)
        return result

    def check_watershed(*args, **kwargs):
        assert refs["distance"]() is None
        return watershed(*args, **kwargs)

    monkeypatch.setattr(pixels, "normalize", track_plane)
    monkeypatch.setattr(ndi, "gaussian_filter", track_votes)
    monkeypatch.setattr(pixels, "_foreground_distance", track_distance)
    monkeypatch.setattr(segmentation, "watershed", check_watershed)
    config = dict(patch_size=64, downsample=1, diameter_px=16, min_area_px=1)
    image = np.arange(67 * 71, dtype=np.uint16).reshape(67, 71)
    result = pixels.infer(image, config, lambda _: np.zeros((1, 4, 64, 64), np.float32))
    assert result.all()
    assert set(refs) == {"plane", "votes", "distance"}
