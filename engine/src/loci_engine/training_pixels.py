"""Image transforms, four-head targets, tiled prediction and instance reconstruction.

The native YX grid remains the measurement grid. Only the scalar analysis copy
and its supervised targets may use the explicitly chosen training resolution.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from itertools import islice, product

import numpy as np

MAX_TILE_WORKERS = 3


def pixel_hash(array: np.ndarray) -> str:
    v = np.ascontiguousarray(array, dtype=array.dtype.newbyteorder("<"))
    h = hashlib.sha256(f"{v.dtype.str}:{v.shape}".encode())
    h.update(memoryview(v).cast("B"))
    return h.hexdigest()


def normalize(image: np.ndarray, factor: int) -> np.ndarray:
    if (
        type(image) is not np.ndarray
        or image.ndim != 2
        or image.dtype.kind not in "iuf"
        or not image.size
        or not np.isfinite(image).all()
    ):
        raise ValueError("Training requires a finite scalar plane")
    if type(factor) is not int or factor not in (1, 2, 4):
        raise ValueError("Select a supported training resolution")
    image = image.astype(np.float64, copy=False)
    lo, hi = np.percentile(image, (1, 99))
    if hi <= lo:
        lo, hi = image.min(), image.max()
    if not np.isfinite(hi - lo) or hi <= lo:
        raise ValueError("The field has no usable intensity range")
    plane = np.clip((image - lo) / (hi - lo), 0, 1).astype(np.float32)
    if factor > 1:
        # Always align the top left with native (0, 0), including odd image dimensions.
        h, w = plane.shape
        padded = np.pad(plane, ((0, -h % factor), (0, -w % factor)), mode="edge")
        plane = padded.reshape(padded.shape[0] // factor, factor, -1, factor).mean((1, 3))
    return np.ascontiguousarray(plane)


def resample_labels(labels: np.ndarray, factor: int) -> np.ndarray:
    if (
        type(labels) is not np.ndarray
        or labels.ndim != 2
        or labels.dtype.kind not in "iu"
        or not labels.size
        or labels.min() < 0
        or labels.max() > 2**32 - 1
    ):
        raise ValueError("Use an unsigned integer instance grid")
    if type(factor) is not int or factor not in (1, 2, 4):
        raise ValueError("Select a supported training resolution")
    if factor == 1:
        return np.ascontiguousarray(labels, dtype=np.uint32)
    y, x = (np.minimum(np.arange(0, n, factor) + factor // 2, n - 1) for n in labels.shape)
    result = labels[np.ix_(y, x)]
    if not np.array_equal(np.unique(labels), np.unique(result)):
        raise ValueError("This resolution loses labels. Use a finer training grid")
    return np.ascontiguousarray(result, dtype=np.uint32)


def prepare_pair(image, labels, config):
    if (
        type(labels) is not np.ndarray
        or type(image) is not np.ndarray
        or labels.shape != image.shape
    ):
        raise ValueError("Training labels must share the native plane")
    factor = config["downsample"]
    return normalize(image, factor), resample_labels(labels, factor)


def _targets(labels: np.ndarray, scale: float):
    # Compute centres on the whole field before sampling fragments of a cell.
    from skimage.segmentation import find_boundaries

    values, idx, counts = np.unique(labels, return_inverse=True, return_counts=True)
    idx = idx.reshape(labels.shape)
    if values.size > 1_000_001:
        raise ValueError("Too many cell IDs")
    y, x = np.nonzero(labels)
    ids = idx[y, x]
    targets = np.zeros((4, *labels.shape), np.float32)
    targets[0] = labels > 0
    targets[1] = find_boundaries(labels, connectivity=2, mode="thick")
    centers = []
    for axis, coords in enumerate((x, y)):
        means = np.bincount(ids, weights=coords, minlength=len(counts)) / counts
        targets[2 + axis, y, x] = np.clip((means[ids] - coords) / scale, -1, 1)
        centers.append(means[values > 0])
    return targets, np.rint(np.stack(centers[::-1], axis=1)).astype(np.int32)


def offset_scale(config):
    return max(8.0, config["diameter_px"] / config["downsample"])


def sample_patches(image, labels, config, rng, *, training=True):
    """Yield X, targets, valid pixels. Padding has no role in the loss."""
    size = config["patch_size"]
    targets, centers = _targets(labels, offset_scale(config))
    h, w = image.shape
    for n in range(config["patches_per_field"]):
        if centers.size and n % 3 != 2:
            cy, cx = centers[rng.integers(len(centers))] + rng.integers(
                -size // 4, size // 4 + 1, 2
            )
        else:
            cy, cx = rng.integers(h), rng.integers(w)
        top, left = (
            min(max(0, int(c) - size // 2), max(0, d - size)) for c, d in ((cy, h), (cx, w))
        )
        valid = np.zeros((size, size), bool)
        valid[: min(size, h), : min(size, w)] = True
        x = image[top : top + size, left : left + size]
        t = targets[:, top : top + size, left : left + size].copy()
        if x.shape != (size, size):
            pad = ((0, size - x.shape[0]), (0, size - x.shape[1]))
            x = np.pad(x, pad, mode="reflect")
            t = np.pad(t, ((0, 0), *pad), mode="constant")
        if training and config["augment"]:
            # Transpose and reflect *vectors* as well as the image and mask.
            if rng.integers(2):
                x, valid = x.T, valid.T
                t = t[[0, 1, 3, 2]].transpose(0, 2, 1)
            for axis in (0, 1):
                if rng.integers(2):
                    x, valid = np.flip(x, axis), np.flip(valid, axis)
                    t = np.flip(t, 1 + axis)
                    t[3 - axis] *= -1
            x = np.clip((x - 0.5) * rng.uniform(0.8, 1.2) + rng.uniform(0.44, 0.56), 0, 1)
        yield x[None].astype(np.float32, copy=True), t.copy(), valid.copy()


def tiled_logits(
    image: np.ndarray, size: int, forward: Callable, check=None, *, paired=False, concurrent_tiles=1
) -> np.ndarray:
    """Accumulate smoothly weighted overlapping patches before any threshold or split."""
    if (
        image.dtype != np.float32
        or image.ndim != 2
        or not image.size
        or not np.isfinite(image).all()
    ):
        raise ValueError("Expected one normalized YX field")
    h, w = image.shape
    if size not in (64, 128, 256, 512):
        raise ValueError("Invalid prediction patch size")
    if (
        type(concurrent_tiles) is not int
        or not 1 <= concurrent_tiles <= MAX_TILE_WORKERS
        or (paired and concurrent_tiles != 1)
    ):
        raise ValueError("Invalid tile concurrency")
    pad = size // 8

    def starts(n):
        return list(range(0, max(0, n - size), size - 2 * pad)) + [max(0, n - size)]

    xs, ys = starts(w), starts(h)
    if h < size or w < size:
        image = np.pad(image, ((0, max(size - h, 0)), (0, max(size - w, 0))), mode="reflect")
    channels = 8 if paired else 4
    total = np.zeros((channels, h, w), np.float32)
    weights = np.zeros((h, w), np.float32)
    axis = np.minimum(1.0, (np.minimum(np.arange(size), np.arange(size)[::-1]) + 1) / (2 * pad))
    window = np.outer(axis, axis).astype(np.float32)[:h, :w]

    def run_tile(origin):
        y, x = origin
        batch = np.ascontiguousarray(image[None, None, y : y + size, x : x + size])
        return forward(batch)

    # Only verified native CPU sessions opt in. Fetch one bounded group and blend
    # in exactly the serial order, including the irregular final overlaps.
    positions = product(ys, xs)
    workers = min(concurrent_tiles, len(xs) * len(ys))
    pool = ThreadPoolExecutor(max_workers=workers) if workers > 1 else nullcontext()
    with pool as executor:
        predict = executor.map if executor else map
        while group := tuple(islice(positions, workers)):
            if check:
                check()
            for (y, x), pred in zip(group, predict(run_tile, group), strict=True):
                if executor and check:
                    check()
                if (
                    not isinstance(pred, np.ndarray)
                    or pred.shape != (1, channels, size, size)
                    or pred.dtype != np.float32
                    or not np.isfinite(pred).all()
                ):
                    raise ValueError("Unexpected prediction tensor")
                total[:, y : y + size, x : x + size] += pred[0, :, :h, :w] * window
                weights[y : y + size, x : x + size] += window
    total /= weights
    if not np.isfinite(total).all():
        raise ValueError("Nonfinite blended scores")
    return total


def _foreground_distance(mask: np.ndarray) -> np.ndarray:
    """Compute the padded Euclidean distance without full-field float64 scratch."""
    from scipy import ndimage as ndi

    # The nearest background pixel must be found globally, including across
    # block boundaries. Only convert its coordinates to distances in blocks.
    nearest = ndi.distance_transform_edt(
        np.pad(mask, 1), return_distances=False, return_indices=True
    )[:, 1:-1, 1:-1]
    distance = np.empty(mask.shape, np.float32)
    size = 256
    for y in range(0, mask.shape[0], size):
        for x in range(0, mask.shape[1], size):
            block = nearest[:, y : y + size, x : x + size]
            grid = np.indices(block.shape[1:], dtype=nearest.dtype)
            grid[0] += y + 1  # Coordinates include the one-pixel background frame.
            grid[1] += x + 1
            # Preserve SciPy's integer subtraction and float64 square, sum
            # and square root before the decoder's single float32 cast.
            delta = (block - grid).astype(np.float64)
            np.multiply(delta, delta, out=delta)
            distance[y : y + size, x : x + size] = np.sqrt(np.add.reduce(delta, axis=0))
    return distance


def decode(logits, config, shape):
    """Watershed on the stitched field. Guarantee a marker for each candidate island."""
    from scipy import ndimage as ndi
    from scipy.special import expit, logit
    from skimage.segmentation import watershed

    factor = config["downsample"]
    if (
        logits.shape != (4, *((n + factor - 1) // factor for n in shape))
        or not np.isfinite(logits).all()
    ):
        raise ValueError("Head dimensions do not match the source grid")
    # Shift only the foreground logit. This applies the same operating
    # point to both inclusion and the body term of watershed competition.
    cut = config.get("foreground_threshold", 0.5)
    if type(cut) not in (int, float) or not 0.05 <= cut <= 0.95:
        raise ValueError("Invalid foreground threshold")
    shifted = logits[0].copy()
    shifted -= logit(cut)
    fg, edge = expit(shifted), expit(logits[1])
    del shifted
    mask = fg >= 0.5
    if not mask.any():
        return np.zeros(shape, np.uint32)
    radius = offset_scale(config)
    y, x = np.nonzero(mask)
    votes = np.zeros(mask.shape, np.float32)
    for_y = np.rint(y + np.tanh(logits[3, y, x]) * radius).astype(np.int32)
    for_x = np.rint(x + np.tanh(logits[2, y, x]) * radius).astype(np.int32)
    on_grid = (for_y >= 0) & (for_x >= 0) & (for_y < mask.shape[0]) & (for_x < mask.shape[1])
    np.add.at(votes, (for_y[on_grid], for_x[on_grid]), 1 - edge[y[on_grid], x[on_grid]])
    # Release the foreground coordinates before allocating the full-field
    # distance transform. Dense fields can have one vote per source pixel.
    del y, x, for_y, for_x, on_grid
    score = ndi.gaussian_filter(votes, max(0.8, radius * 0.08))
    del votes
    distance = _foreground_distance(mask)
    score = mask * (1 - edge) * (distance + radius * 0.22 * np.log1p(score))
    reach = max(2, round(radius * 0.26))
    centers = (
        mask
        & (distance >= max(1, radius * 0.08))
        & (score == ndi.maximum_filter(score, 2 * reach + 1))
    )
    del score, distance
    markers, _ = ndi.label(centers, np.ones((3, 3), bool))
    regions, n = ndi.label(mask)
    if n > 1_000_000:
        raise ValueError("Too many candidate regions. Select a smaller field")
    missing = np.ones(n + 1, bool)
    missing[0] = False
    missing[regions[centers]] = False
    # A disconnected cell does not disappear just because a brighter adjacent
    # component won the local maximum search.
    if missing.any():
        markers[missing[regions]] = regions[missing[regions]] + markers.max()
    del regions, centers, missing
    cells = watershed(edge + 0.35 * (1 - fg), markers=markers, mask=mask)
    del fg, edge, mask, markers
    if factor > 1:
        cells = cells.repeat(factor, 0).repeat(factor, 1)[: shape[0], : shape[1]]
    surviving = np.bincount(cells.ravel()) >= config["min_area_px"]
    surviving[0] = False
    ids = np.cumsum(surviving, dtype=np.uint32)
    ids[~surviving] = 0
    return ids[cells]


def infer(image, config, forward, check=None, *, concurrent_tiles=1):
    p = normalize(image, config["downsample"])
    logits = tiled_logits(
        p, config["patch_size"], forward, check, concurrent_tiles=concurrent_tiles
    )
    del p
    if check:
        check()
    return decode(logits, config, image.shape)
