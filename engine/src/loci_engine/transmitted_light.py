"""Weight-free transmitted-light instance segmentation on one native YX plane.

The user's polarity describes the cell interior. A second, polarity-independent
band estimates local texture, since membranes can have either sign. Only local
filters are tiled. Thresholds, seed competition, watershed and IDs are global.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy import ndimage as ndi
from skimage.segmentation import watershed

from .quantitative import MAX_OBJECTS, Geometry, finite_number, integer, validate_array
from .research_recipe_guide import TRANSMITTED_LIGHT_VERSION as VERSION

BYTES_PER_PIXEL = 176
_FIELDS = {
    "method",
    "modality",
    "polarity",
    "diameter_px",
    "sensitivity",
    "exclude_border",
    "add_seeds",
    "remove_seeds",
}


def validate_settings(settings: dict[str, Any], height: int, width: int) -> None:
    """Validate without reading pixels. Coordinates are integer pixel centres in crop XY."""
    if (
        not isinstance(settings, dict)
        or set(settings) != _FIELDS
        or settings["method"] != "transmitted_light"
    ):
        raise ValueError("Provide exactly the transmitted-light segmentation settings")
    if settings["modality"] not in ("brightfield", "phase_contrast"):
        raise ValueError("Declare brightfield or phase contrast")
    if settings["polarity"] not in ("dark", "bright"):
        raise ValueError("Choose a dark or bright cell interior")
    try:
        finite_number(settings["diameter_px"], "diameter_px", 6, 256)
        finite_number(settings["sensitivity"], "sensitivity", -1, 1)
    except OverflowError as error:
        raise ValueError("Transmitted-light parameter exceeds its numerical range") from error
    if not isinstance(settings["exclude_border"], bool):
        raise ValueError("exclude_border must be boolean")
    used = set()
    for key in ("add_seeds", "remove_seeds"):
        points = settings[key]
        if not isinstance(points, list) or len(points) > 128:
            raise ValueError(f"Provide up to 128 {key} points")
        for p in points:
            if not isinstance(p, list) or len(p) != 2:
                raise ValueError("Each seed is a crop-relative [x, y] pixel pair")
            point = (integer(p[0], "seed x", 0, width - 1), integer(p[1], "seed y", 0, height - 1))
            if point in used:
                raise ValueError("Duplicate or conflicting seed edits")
            used.add(point)


def _features(
    plane: np.ndarray, diameter: float, phase: bool, tile_size: int
) -> tuple[np.ndarray, np.ndarray]:
    """Separate slowly varying illumination and fine contrast without tile-local normalization."""
    h, w = plane.shape
    contrast = np.empty_like(plane)
    texture = np.empty_like(plane)
    sigma = float(np.clip(diameter * 0.022, 0.65, 3.5))
    # Top-hat opening needs the full two-pass radius. Filters use reflected
    # context only on the real image edge. Box sums use float64 accumulators.
    bg = int(math.ceil(0.65 * diameter))
    fine = max(1, round(0.055 * diameter))
    radius = max(1, round(0.08 * diameter))
    halo = math.ceil(4 * sigma) + max(2 * bg, fine + radius)
    for y in range(0, h, tile_size):
        for x in range(0, w, tile_size):
            y0, x0 = max(0, y - halo), max(0, x - halo)
            patch = plane[y0 : y + tile_size + halo, x0 : x + tile_size + halo]
            src = np.s_[y - y0 : y - y0 + tile_size, x - x0 : x - x0 + tile_size]
            dst = np.s_[y : y + tile_size, x : x + tile_size]
            smooth = ndi.gaussian_filter(patch, sigma)
            # Quantize only the internal filter response to bound rounding in
            # sliding means. Measurements always use the original array.
            smooth = np.rint(smooth * 65535)
            mean = ndi.uniform_filter(smooth, 2 * bg + 1, output=np.float64)
            delta = smooth - np.rint(mean).astype(np.float32)
            if phase:
                hat = ndi.white_tophat(smooth, size=2 * bg + 1)
                # A halo is usually much brighter than the surrounding medium.
                # Limit its contribution to the signed foreground cue.
                delta = np.minimum(np.maximum(delta, 0), hat)
            contrast[dst] = np.maximum(delta[src], 0) / 65535
            local = ndi.uniform_filter(smooth, 2 * fine + 1, output=np.float64)
            band = np.abs(smooth - np.rint(local))
            energy = ndi.uniform_filter(band, 2 * radius + 1)
            texture[dst] = np.rint(energy[src]) / 65535
    return contrast, texture


def _support(
    contrast: np.ndarray, texture: np.ndarray, diameter: float, phase: bool, sensitivity: float
) -> np.ndarray:
    """Combine local contrast with above-background texture and fill bounded gaps."""

    # Local texture can come from a dark cell, a bright outline or the two
    # sides of a phase halo. Estimate background spread separately from signal.
    q1, median, top = np.percentile(texture, [25, 50, 99.5])
    spread = max(median - q1, 1 / 65535)
    scale = max(top - median, 0.12 * float(texture.max()), 1 / 65535)
    cut = 2 ** (-sensitivity)
    floor = median + max(2.8 * spread, (0.076 if phase else 0.085) * scale * cut)
    texture_mask = texture > floor
    # Blurred noise also produces local maxima. Require a tail beyond that
    # of an absolute Gaussian response (p99.5 / median about 4.16 before
    # pooling), or a sparse high-contrast feature. This is a heuristic:
    # heterogeneous noise can still pass and dense texture can be rejected.
    if (
        not texture_mask.any()
        or texture.max() < 0.009
        or (top < 4.5 * median and texture.max() < 8 * median)
        or (top < median + 4 * spread and texture.max() < median + 9 * spread)
    ):
        return np.zeros_like(texture_mask)
    signed = ndi.uniform_filter(contrast, 2 * round(0.05 * diameter) + 1)
    q, upper = np.percentile(signed, [50, 99.5])
    signed_mask = signed > q + max(
        0.32 * (upper - q) * cut, 0.12 * float(signed.max()), 0.9 * median
    )
    # The pooled texture footprint overshoots a sharp boundary. Keep the
    # supported interior and let the polarity cue restore low-texture centres.
    margin = max(1, round(0.05 * diameter))
    interior = ndi.minimum_filter(texture_mask, 2 * margin + 1)
    evidence = ndi.maximum_filter(texture_mask, 2 * round(0.2 * diameter) + 1)
    mask = interior | (signed_mask & evidence)
    # With a quiet background the signed contour is more precise than
    # the pooled texture footprint, particularly on flat cell interiors.
    if signed.max() > 0.18 and median < 0.001:
        mask = signed_mask & evidence
    # A uniform interior can reach the image edge, where hole filling cannot
    # restore it. Extend only existing regions through same-polarity pixels
    # up to a cell radius from texture. Do not create extra foreground islands.
    reach = ndi.maximum_filter(texture_mask, 2 * round(0.5 * diameter) + 1)
    mask = ndi.binary_propagation(mask, mask=mask | (signed_mask & reach))
    gap = max(1, round(0.065 * diameter))
    mask = ndi.minimum_filter(ndi.maximum_filter(mask, 2 * gap + 1), 2 * gap + 1)
    mask = ndi.gaussian_filter(mask.astype(np.float32), max(0.55, diameter * 0.04)) > 0.5
    holes, n = ndi.label(~mask)
    area = np.bincount(holes.ravel(), minlength=n + 1)
    fill = area < 0.7 * diameter**2
    fill[0] = False
    fill[holes[[0, -1], :]] = False
    fill[holes[:, [0, -1]]] = False
    mask |= fill[holes]
    return mask


def _centres(
    mask: np.ndarray, diameter: float, regions: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Find deep centres, reinforced by inward boundary votes at two scales."""
    # An explicit exterior gives symmetric distances for edge objects.
    distance = ndi.distance_transform_edt(np.pad(mask, 1))[1:-1, 1:-1].astype(np.float32)
    smooth = ndi.gaussian_filter(mask.astype(np.float32), max(0.8, 0.055 * diameter))
    y, x = np.nonzero(mask & (distance <= 1))
    votes = np.zeros_like(distance)
    dy = ndi.sobel(smooth, axis=0)[y, x]
    dx = ndi.sobel(smooth, axis=1)[y, x]
    norm = np.maximum(np.hypot(dx, dy), 1e-6)
    h, w = mask.shape
    for r in (0.36 * diameter, 0.47 * diameter):
        yy = np.rint(y + r * dy / norm).astype(np.int32)
        xx = np.rint(x + r * dx / norm).astype(np.int32)
        ok = (yy >= 0) & (yy < h) & (xx >= 0) & (xx < w)
        np.add.at(votes, (yy[ok], xx[ok]), 1)
    votes = ndi.gaussian_filter(votes, max(0.75, 0.09 * diameter))
    score = ndi.gaussian_filter(
        np.minimum(distance, 0.42 * diameter), max(0.65, 0.075 * diameter)
    ) * (1 + 1.5 * np.minimum(votes, 1) * diameter / 30)
    radius = round(0.41 * diameter)
    peaks = (score == ndi.maximum_filter(score, 2 * radius + 1)) & (
        distance >= max(1, 0.105 * diameter)
    )
    components, count = ndi.label(peaks)
    if count > MAX_OBJECTS:
        raise ValueError("Too many cell centres. Select a smaller crop or increase the diameter.")
    # One representative per plateau. A diagonal or ring can leave several
    # disconnected, exactly tied maxima inside one suppression window. They
    # cannot differ in score in that window, so break ties in raster order.
    candidates = np.flatnonzero(peaks)
    _, first = np.unique(components.ravel()[candidates], return_index=True)
    seeds = np.zeros_like(mask)
    for idx in candidates[np.sort(first)]:
        y, x = divmod(int(idx), w)
        window = np.s_[max(0, y - radius) : y + radius + 1, max(0, x - radius) : x + radius + 1]
        # Keep tied peaks on distinct islands of foreground.
        if not np.any(seeds[window]) or not np.any(regions[window][seeds[window]] == regions[y, x]):
            seeds[y, x] = True
    return distance, seeds


def segment_transmitted(
    image: np.ndarray,
    geometry: Geometry,
    settings: dict[str, Any],
    *,
    working_bytes: int,
    tile_size: int = 1024,
) -> tuple[np.ndarray, dict[str, Any], list[list[int]]]:
    """Return native labels, versioned settings and non-persistent preview seed locations."""
    raw = validate_array(
        image, geometry=geometry, working_bytes=working_bytes, bytes_per_voxel=BYTES_PER_PIXEL
    )
    if raw.ndim != 2:
        raise ValueError("Transmitted light requires one native 2D plane")
    validate_settings(settings, *raw.shape)
    integer(tile_size, "tile_size", 64, 65536)
    geometry.orthogonal_spacing()
    diameter = float(settings["diameter_px"])
    phase = settings["modality"] == "phase_contrast"
    min_area = max(4, round(0.105 * diameter**2))
    low, high = np.percentile(raw.view(np.uint8) if raw.dtype == np.bool_ else raw, [0.05, 99.95])
    # A small, isolated object can occupy less than a percentile tail. If
    # the usual interval misses strong contrast, recover a tail supported
    # by at least one minimum area, without stretching to a single defect.
    span = high - low
    if min_area < raw.size * 0.0005 and (raw.min() < low - span or raw.max() > high + span):
        left, right = min_area - 1, raw.size - min_area
        ordered = np.partition(raw.ravel(), (left, right))
        if ordered[left] < low - span:
            low = float(ordered[left])
        if ordered[right] > high + span:
            high = float(ordered[right])
        del ordered
    elif high <= low:
        low, high = float(raw.min()), float(raw.max())
    seeds = np.zeros(raw.shape, bool)
    labels = np.zeros(raw.shape, np.uint32)
    if high > low:
        plane = np.clip((raw.astype(np.float64) - low) / (high - low), 0, 1).astype(np.float32)
        if settings["polarity"] == "dark":
            np.subtract(1, plane, out=plane)
        # Suppress isolated sensor impulses before smoothing spreads them
        # into a plausible small object. Test only the normalized detector
        # plane. The original array still supplies every measurement.
        local = ndi.uniform_filter(plane, 3, mode="mirror")
        impulses = np.abs(plane - local) > 2 / 3
        if impulses.any():
            plane[impulses] = ndi.median_filter(plane, 3, mode="mirror")[impulses]
        del local, impulses
        contrast, texture = _features(plane, diameter, phase, tile_size)
        mask = _support(contrast, texture, diameter, phase, float(settings["sensitivity"]))
        del plane, contrast, texture
        regions, n = ndi.label(mask)
        keep = np.bincount(regions.ravel(), minlength=n + 1) >= min_area
        keep[0] = False
        mask = keep[regions]
        if mask.any():
            distance, seeds = _centres(mask, diameter, regions)
        del regions
    else:
        mask = seeds.copy()
    for x, y in settings["remove_seeds"]:
        if not seeds[y, x]:
            raise ValueError("Only an existing automatic centre can be removed. Refresh preview.")
        seeds[y, x] = False
    for x, y in settings["add_seeds"]:
        if not mask[y, x] or seeds[y, x]:
            raise ValueError(
                "Place added centres inside detected foreground, away from existing seeds."
            )
        seeds[y, x] = True
    indices = np.flatnonzero(seeds)
    if indices.size > MAX_OBJECTS:
        raise ValueError("Too many centres. Select a smaller crop.")
    if indices.size:
        markers = np.zeros(mask.shape, np.int32)
        markers.ravel()[indices] = np.arange(1, indices.size + 1)
        instances = watershed(
            -np.minimum(distance, 0.24 * diameter), markers, mask=mask, connectivity=1
        )
        keep = np.bincount(instances.ravel(), minlength=indices.size + 1) >= min_area
        keep[0] = False
        if settings["exclude_border"]:
            keep[instances[[0, -1], :]] = False
            keep[instances[:, [0, -1]]] = False
        ids = np.cumsum(keep, dtype=np.uint32)
        ids[~keep] = 0
        labels = ids[instances]
        for x, y in settings["add_seeds"]:
            if not labels[y, x]:
                raise ValueError(
                    "An added centre produced a filtered cell. Adjust the seed or border setting."
                )
    record = {
        **settings,
        "algorithm_version": VERSION,
        "count": int(labels.max()),
        "scientific_validation": "unvalidated-research-method",
        "diagnostics": {
            "seed_count": int(indices.size),
            "minimum_area_px": min_area,
            "normalization_bounds": [float(low), float(high)],
        },
    }
    points = np.column_stack(np.unravel_index(indices, mask.shape)[::-1]).tolist()
    return labels, record, points
