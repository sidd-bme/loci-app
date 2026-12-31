"""Image-only scale selection for the experimental Compact fluorescence model.

One native YX plane, bright nuclei on a dark background. Diameters are input
scale hints in pixels, never measurements of individual nuclei. The smoothed
copy is discarded before inference. A refusal is not an empty segmentation.
"""

from dataclasses import dataclass
from math import sqrt

import numpy as np
from scipy import ndimage
from skimage.filters import threshold_otsu

from scripts.qa import nuclei_grid as grid

MAX_PIXELS = 4096**2
MIN_AREA = 40


@dataclass(frozen=True)
class Estimate:
    reason: str
    diameter_px: float | None = None
    grid_px: int | None = None
    native_px: float | None = None
    support_px: float | None = None


def nearest_grid(diameter: float) -> int:
    """Preserve the original 1.5x boundary and all five transition ties."""
    if not np.isfinite(diameter) or diameter <= 0:
        raise ValueError("Expected a positive finite diameter")
    if diameter < 32 / sqrt(1.5):
        return 21
    if diameter <= 32 * sqrt(1.5):
        return 32
    return grid.choose(diameter, 48)


def _compact_areas(regions, bright):
    """Keep locally filled shapes backed by enough native signal.

    Area / (2 pi times mean squared radius) is 1 for a continuous disk.
    Unlike a bounding-box aspect ratio, it rejects diagonal fibres too.
    """
    areas = np.bincount(regions.ravel())[1:]
    usable = np.r_[
        False,
        (areas <= np.pi * (1.5 * grid.LARGE[-1] / 2) ** 2)
        & (2 * areas <= regions.size),
    ]
    # A ramp or stripe spanning the field gives no bounded diameter.
    for view in (regions, regions.T):
        usable[np.intersect1d(view[0], view[-1])] = False
    # Exclude oversized regions before allocating coordinate arrays.
    rows, cols = np.nonzero(usable[regions])
    ids = regions[rows, cols] - 1
    count = np.bincount(ids, minlength=areas.size)
    moment = np.zeros(areas.size)
    for coord in (rows, cols):
        total = np.bincount(ids, coord, minlength=areas.size)
        squares = np.bincount(ids, coord * coord, minlength=areas.size)
        moment += squares - total**2 / np.maximum(count, 1)
    hits = np.bincount(ids, bright[rows, cols], minlength=areas.size)
    compact = (hits >= MIN_AREA) & (count**2 >= 0.6 * 2 * np.pi * moment)
    return areas[compact], hits[compact], areas.sum()


def _diameter(areas):
    return float(np.median(2 * np.sqrt(areas / np.pi)))


def estimate(x: np.ndarray) -> Estimate:
    """Take the exact normalized float32 analysis plane used by Compact."""
    if (
        type(x) is not np.ndarray
        or x.ndim != 2
        or x.dtype != np.float32
        or min(x.shape) < 2
        or x.size > MAX_PIXELS
        or not np.isfinite(x).all()
        or x.min() < 0
        or x.max() > 1
    ):
        raise ValueError("Expected a bounded normalized float32 YX plane")
    if x.min() == x.max():
        return Estimate("constant")
    smooth = ndimage.gaussian_filter(x, sigma=3.0)
    if smooth.std(dtype=np.float64) < 0.25 * x.std(dtype=np.float64):
        return Estimate("weak-structure")
    bright = x > threshold_otsu(x)
    components = grid.clip.components(bright)
    native = grid.fly.choose_grid(components)[0] if components.any() else None
    # Don't let the blur join an already well-supported population.
    intact, _, initial = _compact_areas(components, bright)
    if native is not None and intact.size and 2 * intact.sum() >= initial:
        typical = _diameter(intact)
        if typical / 1.5 <= native <= typical * 1.5 and native <= 1.5 * grid.LARGE[-1]:
            return Estimate("native", native, nearest_grid(native), native, typical)

    coarse = grid.clip.components(smooth > threshold_otsu(smooth))
    areas, hits, total = _compact_areas(coarse, bright)
    if not areas.size or 4 * areas.sum() < total:
        return Estimate("insufficient-support", native_px=native)

    # One vote per compact shape. Reject isolated flecks below a quarter
    # of the diameter that contains half the supported area.
    ordered = np.sort(areas)
    pivot = ordered[np.searchsorted(2 * np.cumsum(ordered), ordered.sum())]
    keep = 16 * areas >= pivot
    support = _diameter(areas[keep])
    # Rescue a gross underestimate only when the larger shapes have gaps
    # at native resolution. Avoid scaling up ordinary mixtures of sizes.
    if native is None or support >= 2 * native:
        if 4 * hits[keep].sum() > 3 * areas[keep].sum():
            return Estimate("conflicting-sizes", native_px=native, support_px=support)
        return Estimate("fragmented", support, nearest_grid(support), native, support)
    if native >= 2 * support or native > 1.5 * grid.LARGE[-1]:
        return Estimate("conflicting-sizes", native_px=native, support_px=support)
    return Estimate("native", native, nearest_grid(native), native, support)


def predict_at(x, diameter, forward):
    """Use exactly one selected grid. Never re-estimate the diameter here."""
    if type(diameter) is not int or diameter not in (
        *grid.fly.GRID.values(),
        *grid.LARGE,
    ):
        raise ValueError("Choose a supported Compact grid before inference")
    if diameter in grid.LARGE:
        pads, size = grid.geometry(x.shape, diameter)
        scaled = grid.fly.study.rescale(np.pad(x, pads, mode="reflect"), size, True)
    else:
        # 21 is the historical name of the 1.5x input sampling setting.
        factor = {21: 1.5, 32: 1.0, 48: 2 / 3}[diameter]
        size = tuple(round(side * factor) for side in x.shape)
        scaled = grid.fly.study.rescale(x, size, factor < 1) if factor != 1 else x
    heads = grid.tiled_logits(
        scaled, grid.original.fields.SIZE, forward, check=grid.original.cap.check_memory
    )
    if diameter in grid.LARGE:
        heads = grid.restore(heads, x.shape, diameter)
    elif diameter != 32:
        heads = np.stack([grid.fly.study.rescale(h, x.shape, False) for h in heads])
    active, delta = grid.fly.prior.guidance(x)
    if active:
        heads[0] = 0.25 * heads[0] + 12 * delta
    cfg = grid.original.fields.config("occupancy", 2026)
    cfg["diameter_px"] = diameter
    return grid.decode(heads, cfg, x.shape)
