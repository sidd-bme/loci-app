"""Experimental follow-up for fields with many compact shapes and small flecks."""

import math

import numpy as np
from scipy.ndimage import gaussian_filter
from skimage.filters import threshold_otsu

from scripts.qa import nuclear_size as size


def _population(mask, bright, min_fraction):
    areas, hits, total = size._compact_areas(size.grid.clip.components(mask), bright)
    if areas.size < 5 or areas.sum() < min_fraction * total:
        return None
    ordered = np.sort(areas)
    pivot = ordered[np.searchsorted(2 * np.cumsum(ordered), ordered.sum())]
    keep = 16 * areas >= pivot
    if keep.sum() < 5:
        return None
    return size._diameter(areas[keep]), float(hits[keep].sum() / areas[keep].sum())


def estimate(x: np.ndarray) -> size.Estimate:
    """Reconsider a small native median only with agreement across two resolutions."""
    first = size.estimate(x)
    if first.native_px is None or first.reason == "fragmented":
        return first

    bright = x > threshold_otsu(x)
    native = _population(bright, bright, 0.2)
    if native is None or native[0] < 1.5 * first.native_px:
        return first
    smooth = gaussian_filter(x, 3.0)
    coarse = _population(smooth > threshold_otsu(smooth), bright, 0.5)
    # A second, larger size class with solid interiors can be genuine.
    # Do not overwrite a smaller population just because it covers less area.
    if coarse is None or coarse[1] > 0.95:
        return first
    a, b = native[0], coarse[0]
    if b < 1.5 * first.native_px or max(a, b) > 1.25 * min(a, b):
        return first
    diameter = math.sqrt(a * b)
    return size.Estimate(
        "agreement", diameter, size.nearest_grid(diameter), first.native_px, b
    )


def predict(x: np.ndarray, forward) -> tuple[size.Estimate, np.ndarray | None]:
    """Run experimental Compact on one normalized fluorescence plane.

    A missing mask means no inference was attempted. A returned all-zero
    mask means the model ran and the decoder found no instances.
    """
    choice = estimate(x)
    if choice.grid_px is None:
        return choice, None
    return choice, size.predict_at(x, choice.grid_px, forward)
