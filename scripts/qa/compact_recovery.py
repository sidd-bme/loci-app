"""One experimental readout of frozen Compact heads. See COMPACT_RECOVERY.md."""

import numpy as np
from loci_engine.training_pixels import decode, normalize, tiled_logits
from scipy import ndimage as ndi
from scipy.special import expit
from skimage.filters import threshold_otsu
from skimage.segmentation import watershed

from scripts.qa import nuclei_external as fly
from scripts.qa import nuclei_fields as fields
from scripts.qa import nuclei_transfer as study
from scripts.qa import nuclei_transfer_score as prior

MIN_AREA = 8
METHODS = ("guided", "floor", "recover")


def two_cores(region, heads, diameter):
    """Require a second body, with spatially consistent offset evidence, before splitting."""
    depth = ndi.distance_transform_edt(np.pad(region, 1))[1:-1, 1:-1]
    markers, n = ndi.label(region & (depth > 1) & (heads[1] < 0))
    if n < 2:
        return None
    keep = np.bincount(markers.ravel()) >= 3
    keep[0] = False
    if keep.sum() != 2:
        return None
    markers = np.where(keep, np.cumsum(keep), 0)[markers]
    centers, votes = [], []
    for i in (1, 2):
        y, x = np.nonzero(markers == i)
        coords = np.stack([y, x])
        # The last two heads are X, Y. Offsets are fractions of the native diameter.
        endpoints = coords + diameter * np.tanh(np.stack([heads[3, y, x], heads[2, y, x]]))
        if endpoints.var(axis=1).sum() >= coords.var(axis=1).sum():
            return None  # Zero or divergent offsets do not corroborate two centres.
        centers.append(coords.mean(axis=1))
        votes.append(np.median(endpoints, axis=1))
    axis = centers[1] - centers[0]
    separation = np.linalg.norm(axis)
    if separation < diameter / 5 or (votes[1] - votes[0]) @ axis < separation * diameter / 5:
        return None
    energy = expit(heads[1]) + 0.35 * (1 - expit(heads[0])) - 0.35 * depth / depth.max()
    split = watershed(energy, markers, mask=region)
    if (np.bincount(split.ravel())[1:] < MIN_AREA).any() or np.any(region & (split == 0)):
        return None
    return split


def local_spots(signal, blocked, floor, cutoff, noise):
    """Grow isolated peaks to local contours. Never cut a spot out of another mask."""
    candidates = (
        ~blocked
        & (signal - ndi.minimum_filter(signal, 17) >= max(0.375 * cutoff, noise))
        & (signal == ndi.maximum_filter(signal, 5))
    )
    y, x = np.nonzero(candidates)
    occupied = blocked.copy()
    for k in np.argsort(-signal[y, x], kind="stable"):
        cy, cx = int(y[k]), int(x[k])
        if occupied[cy, cx]:
            continue
        box = tuple(
            slice(max(0, c - 8), min(n, c + 9)) for c, n in zip((cy, cx), signal.shape, strict=True)
        )
        yy, xx = np.ogrid[box]
        r2 = (yy - cy) ** 2 + (xx - cx) ** 2
        ring = signal[box][(r2 >= 25) & (r2 <= 64) & ~blocked[box]]
        if ring.size < 8:
            continue
        background = np.median(ring)
        amplitude = signal[cy, cx] - background
        supported = bool(floor[cy, cx])
        if amplitude < max((0.375 if supported else 0.5) * cutoff, noise):
            continue
        labels, _ = ndi.label(signal[box] >= background + 0.4 * amplitude)
        region = labels == labels[cy - box[0].start, cx - box[1].start]
        if not MIN_AREA <= region.sum() <= 64 or (region & occupied[box]).any():
            continue
        # A component reaching the window limit may extend farther. Real frame edges
        # inside the window are allowed. Use its measured contour, never a template.
        if r2[region].max() >= 64:
            continue
        height, width = (int(np.ptp(axis)) + 1 for axis in np.nonzero(region))
        if region.sum() * 2 < height * width or max(height, width) > 2 * min(height, width):
            continue
        occupied[box][region] = True
        yield box, region, "supported" if supported else "peak"


def recover(x, heads, diameter, guided, floor):
    """Remove low-contrast calls, test for two bodies, then search the residual field."""
    signal = ndi.gaussian_filter(x, 1)
    cutoff = float(threshold_otsu(x))
    noise = 4 * float(np.median(np.abs(np.diff(x, axis=1))))
    out = np.zeros_like(guided)
    origins = []
    for old, bounds in enumerate(ndi.find_objects(guided), 1):
        box = tuple(
            slice(max(0, s.start - 6), min(n, s.stop + 6))
            for s, n in zip(bounds, x.shape, strict=True)
        )
        region = guided[box] == old
        distance = ndi.distance_transform_edt(~region)
        rim = signal[box][(distance >= 3) & (distance <= 6) & (guided[box] == 0)]
        if rim.size >= 8 and signal[box][region].max() - np.median(rim) < max(
            0.375 * cutoff, noise
        ):
            continue
        split = two_cores(region, heads[(slice(None), *box)], diameter)
        if split is None:
            origins.append(("retained", old))
            out[box][region] = len(origins)
        else:
            for i in (1, 2):
                origins.append(("split", old))
                out[box][split == i] = len(origins)
    # Suppressed low-contrast calls cannot be reintroduced through the peak path.
    for box, region, kind in local_spots(signal, guided > 0, floor, cutoff, noise):
        origins.append((kind, 0))
        out[box][region] = len(origins)
    return out, origins


def readouts(image, forward):
    """Return original, relaxed-area and conditional masks from one identical forward pass."""
    if image.shape == fly.SHAPE:
        _, width = fly.choose_grid(study.otsu(image))
        diameter = fly.GRID[width]
    elif image.shape == (1104, 1104):
        width, diameter = 736, 48
    else:
        raise ValueError("Unknown native grid")
    x = normalize(image, 1)
    plane = study.rescale(x, (width, width), width < len(x)) if width != len(x) else x
    heads = tiled_logits(plane, fields.SIZE, forward)
    if width != len(x):
        heads = np.stack([study.rescale(h, x.shape, False) for h in heads])
    active, delta = prior.guidance(x)
    if active:
        heads[0] = 0.25 * heads[0] + 12 * delta
    config = dict(
        fields.config("occupancy", fields.SEEDS[0]), diameter_px=diameter, min_area_px=MIN_AREA
    )
    floor = decode(heads, config, x.shape)
    # The engine filters only after watershed. Removing small IDs must exactly
    # reproduce the original Guided masks, checked against all archived results.
    keep = np.bincount(floor.ravel()) >= 40
    keep[0] = False
    guided = np.where(keep, np.cumsum(keep, dtype=np.uint32), np.uint32(0))[floor]
    mask, origins = recover(x, heads, diameter, guided, floor)
    return dict(guided=guided, floor=floor, recover=mask), origins
