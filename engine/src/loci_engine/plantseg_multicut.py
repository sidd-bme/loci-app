"""Fixed PlantSeg watershed and Multicut for an already provisioned decoder worker.

The call sequence and parameters follow the MIT-licensed PanSeg 2.3.0 functions
dt_watershed/multicut at 805efae6e344d4d0865ec03dc0b576cab1b6d133. Implemented
against ELF's numerical API. This module never selects or launches an interpreter.
"""

# MIT License
#
# Copyright (c) 2024 European Molecular Biology Laboratory
# Copyright (c) 2019 Heidelberg Collaboratory for Image Processing
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from importlib.metadata import PackageNotFoundError, version

import numpy as np

from .plantseg_decoder_worker import partition as _partition
from .plantseg_ovules import (
    BoundaryPrediction,
    check_cancel,
    digest,
    preflight,
    validate_boundary_receipt,
)

DECODER_COMMIT = "805efae6e344d4d0865ec03dc0b576cab1b6d133"
DECODER_PACKAGES = {
    "python-elf": "0.9.3",
    "bioimage-cpp": "0.10.0",
    "numpy": "2.5.5",
    "scipy": "1.18.1",
    "scikit-image": "0.26.0",
}


@dataclass(frozen=True)
class PlantCells:
    labels: np.ndarray
    measurements: list[dict]
    receipt: dict


def decoder_status():
    installed = {}
    for name in DECODER_PACKAGES:
        try:
            installed[name] = version(name)
        except PackageNotFoundError:
            installed[name] = None
    return {
        "ready": installed == DECODER_PACKAGES,
        "required": dict(DECODER_PACKAGES),
        "installed": installed,
    }


def _crop(shape, bounds):
    if not isinstance(bounds, (list, tuple)) or len(bounds) != 3:
        raise ValueError("Specify three half-open ZYX crop bounds in the real input context")
    for axis, bound in zip(shape, bounds, strict=True):
        if (
            not isinstance(bound, (list, tuple))
            or len(bound) != 2
            or any(type(n) is not int for n in bound)
            or not 0 <= bound[0] < bound[1] <= axis
        ):
            raise ValueError("PlantSeg analysis crop lies outside the native context")
    return tuple(slice(a, b) for a, b in bounds)


def decode_plantseg_cells(prediction, raw_zyx, *, spacing_zyx_um, crop_zyx, cancel_check=None):
    """Partition the full context, then crop and measure original source voxels.

    Background follows the archived ovule workflow: the largest context component
    must occupy at least four corners. Crops lacking that exterior evidence fail.
    """

    def run_partition(boundary, check):
        status = decoder_status()
        if not status["ready"]:
            raise ValueError(
                "The pinned PlantSeg ELF / bioimage-cpp decoder is unavailable in this worker"
            )
        return _partition(boundary, check), status["installed"], {}

    return _decode(
        prediction,
        raw_zyx,
        spacing_zyx_um=spacing_zyx_um,
        crop_zyx=crop_zyx,
        run_partition=run_partition,
        cancel_check=cancel_check,
    )


def _decode(prediction, raw_zyx, *, spacing_zyx_um, crop_zyx, run_partition, cancel_check):
    check_cancel(cancel_check)
    if not isinstance(prediction, BoundaryPrediction) or not isinstance(raw_zyx, np.ndarray):
        raise ValueError("PlantSeg requires the bound native probability field and raw context")
    grid = preflight(raw_zyx.shape, raw_zyx.dtype, spacing_zyx_um)
    region = _crop(raw_zyx.shape, crop_zyx)
    receipt = deepcopy(prediction.receipt)
    boundary = prediction.probabilities
    validate_boundary_receipt(receipt, grid)
    if (
        not isinstance(boundary, np.ndarray)
        or boundary.dtype != np.dtype("<f4")
        or boundary.shape != raw_zyx.shape
    ):
        raise ValueError("PlantSeg source grid or checkpoint differs from the boundary receipt")
    raw = np.array(raw_zyx, copy=True, order="C")
    boundary = np.array(boundary, copy=True, order="C")
    if (
        not np.isfinite(boundary).all()
        or boundary.min() < 0
        or boundary.max() > 1
        or not np.isfinite(raw).all()
        or digest(raw) != receipt.get("raw_sha256")
        or digest(boundary) != receipt.get("boundary_sha256")
    ):
        raise ValueError("PlantSeg boundary or raw voxel values disagree with the receipt")
    partition, versions, distribution = run_partition(boundary, lambda: check_cancel(cancel_check))
    check_cancel(cancel_check)
    if (
        partition.shape != raw.shape
        or partition.dtype.kind not in "ui"
        or partition.min() < 0
        or partition.max() > np.iinfo(np.uint32).max
    ):
        raise ValueError("PlantSeg partition is not a native unsigned instance grid")
    ids, counts = np.unique(partition, return_counts=True)
    bg = int(ids[np.argmax(counts)])
    corners = partition[np.ix_([0, -1], [0, -1], [0, -1])]
    support = int(np.count_nonzero(corners == bg))
    if support < 4:
        raise ValueError("PlantSeg cannot identify exterior background from this context")
    crop = partition[region]
    labels = np.array(crop, copy=True, dtype="<u4")
    if bg:
        labels[crop == 0] = bg
        labels[crop == bg] = 0
    ids, inverse, counts = np.unique(labels.ravel(), return_inverse=True, return_counts=True)
    sums = np.bincount(inverse, weights=raw[region].ravel(), minlength=len(ids))
    volume = float(np.prod(grid["spacing_zyx_um"]))
    measurements = [
        {
            "label": int(label),
            "voxel_count": int(n),
            "volume_um3": float(n * volume),
            "raw_sum": float(total),
            "raw_mean": float(total / n),
        }
        for label, n, total in zip(ids, counts, sums, strict=True)
        if label
    ]
    labels = np.frombuffer(labels.tobytes(), dtype="<u4").reshape(labels.shape)
    result = {
        "schema": "loci.plantseg-multicut/v1",
        "boundary": deepcopy(receipt),
        "panseg_commit": DECODER_COMMIT,
        "runtime": versions,
        "watershed": {
            "stacked": True,
            "threshold": 0.5,
            "sigma_seeds": 2.0,
            "sigma_weights": 0.0,
            "min_size": 50,
            "threads": 2,
        },
        "multicut": {"solver": "Kernighan-Lin", "beta": 0.5, "post_minsize": 50},
        "background_policy": "swap largest partition with zero after four-corner exterior check",
        "background_component": bg,
        "background_corners_of_eight": support,
        "crop_in_context_zyx": [[sl.start, sl.stop] for sl in region],
        "output_axes": "ZYX",
        "output_kind": "cell-instance-labels",
        "labels_sha256": digest(labels),
        "raw_crop_sha256": digest(raw[region]),
        "object_count": len(measurements),
    }
    check_cancel(cancel_check)
    if distribution:
        result["runtime_distribution"] = distribution
    return PlantCells(labels, measurements, result)
