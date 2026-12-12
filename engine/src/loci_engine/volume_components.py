"""Stitch six-connected components across Z slabs in native ZYX raster order."""

import numpy as np
from scipy import ndimage as ndi

from .large_components import MAX_CORES, MAX_PROVISIONAL, _union

_MIN_VOXELS = 1024**2
_SLAB_VOXELS = 2 * 1024**2
_MAX_PLANES = 8
_BLOCK = 65536


def _blocks(labels: np.ndarray):
    flat = labels.reshape(-1)
    for start in range(0, flat.size, _BLOCK):
        yield flat[start : start + _BLOCK]


def _stitch(labels: np.ndarray, depth: int, count: int) -> None:
    parent = np.arange(count + 1, dtype=np.int32)
    for z in range(depth, len(labels), depth):
        # Only coincident XY positions on consecutive Z planes share a face.
        # Deduplicate each bounded batch to avoid one Python call per voxel.
        for a, b in zip(_blocks(labels[z - 1]), _blocks(labels[z]), strict=True):
            joined = (a != 0) & (b != 0)
            if joined.any():
                pairs = (a[joined].astype(np.int64) << 32) | b[joined]
                for key in np.unique(pairs).tolist():
                    _union(parent, key >> 32, key & 0xFFFFFFFF)

    # Each slab is a contiguous raster interval. Its scipy IDs are in first
    # occurrence order and _union retains the lower provisional ID. Resolve
    # even late joins before compacting the surviving roots in that order.
    ids = np.arange(count + 1, dtype=np.int32)
    roots = parent == ids
    if roots.all():
        return
    while not roots[parent].all():
        parent = parent[parent]
    ranks = np.cumsum(roots, dtype=np.int32) - 1  # background remains zero
    mapping = ranks[parent]
    for block in _blocks(labels):
        block[:] = mapping[block]


def _label_slabs(mask: np.ndarray, depth: int) -> np.ndarray:
    labels = np.empty(mask.shape, dtype=np.int32)
    count = 0
    for start in range(0, len(mask), depth):
        slab = labels[start : start + depth]
        local = ndi.label(mask[start : start + depth], output=slab)
        if count + local > MAX_PROVISIONAL:
            # The provisional count is not the final object count. Preserve
            # the old path and its post-filter limits on fragmented inputs.
            ndi.label(mask, output=labels)
            return labels
        if count and local:
            for block in _blocks(slab):
                np.add(block, count, out=block, where=block != 0)
        count += local
    if count > 1:
        _stitch(labels, depth, count)
    return labels


def label_components(mask: np.ndarray) -> np.ndarray:
    """Label a budget-checked 3D mask. The mask and final labels remain dense."""
    nz, ny, nx = mask.shape
    depth = min(_MAX_PLANES, max(1, _SLAB_VOXELS // (ny * nx)))
    # A very thin, deep stack can otherwise require millions of SciPy calls.
    if mask.size < _MIN_VOXELS or nz <= depth or nz > depth * MAX_CORES:
        return ndi.label(mask)[0]
    return _label_slabs(mask, depth)
