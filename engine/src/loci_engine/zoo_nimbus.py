"""Nimbus V1 marker scores for one complete, explicitly declared field.

The caller binds the original scalar channel and the exact registered cell
label revision. No thresholds, phenotypes, or staining identities are inferred.
See docs/design/ZOO_NIMBUS.md for differences between the paper and release.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

_REPO = "JLrumberger/Nimbus-Inference"
_REVISION = "3affc9e774d68408701e44ed6136b1e13503c639"
_QUANTILE = 0.999
MIN_SIDE = 64
MAX_SIDE = 1024
SIDE_MULTIPLE = 32


@dataclass(frozen=True, slots=True)
class NimbusProfile:
    profile_id: str = "nimbus-v1"
    name: str = "Nimbus V1"
    artifact_id: str = _REPO
    version: str = "V1"
    filename: str = "V1.pt"
    bytes: int = 142_552_114
    sha256: str = "0651a3852fbafc03be415a1ec80ef947cc1913a081cf0bc649301ade887a82a9"
    url: str = f"https://huggingface.co/{_REPO}/resolve/{_REVISION}/V1.pt"
    rdf_url: str = f"https://huggingface.co/{_REPO}/tree/{_REVISION}"
    terms: str = "MIT"
    dtypes: tuple[str, ...] = ("uint8", "uint16", "float32")
    domain: str = (
        "One original multiplex marker channel and registered whole-cell IDs in a single "
        "complete field."
    )
    processing: str = (
        "Normalize by the 0.999 quantile of positive pixels, run half-resolution release TTA "
        "(four repeats of 270° and two flips), then average unthresholded scores over each "
        "original cell."
    )


MODEL = NimbusProfile()


@dataclass(frozen=True, slots=True)
class NimbusScores:
    object_ids: np.ndarray
    scores: np.ndarray
    metadata: dict


def _prepare(raw, labels):
    if (
        type(raw) not in (np.ndarray, np.memmap)
        or raw.ndim != 2
        or raw.dtype.name not in MODEL.dtypes
        or any(not MIN_SIDE <= side <= MAX_SIDE or side % SIDE_MULTIPLE for side in raw.shape)
    ):
        raise ValueError(
            "Nimbus requires one uint8, uint16 or float32 YX marker field, "
            "each side 64–1024 and divisible by 32."
        )
    if (
        type(labels) not in (np.ndarray, np.memmap)
        or labels.shape != raw.shape
        or labels.dtype.kind not in "ui"
    ):
        raise ValueError("Nimbus needs registered integer cell labels on the same YX grid.")
    # Check dimensions before allocating either snapshot. Validate before
    # narrowing so that neither signed nor unsigned IDs can wrap.
    source = np.array(raw, copy=True, order="C")
    cells = np.array(labels, copy=True, order="C")
    if int(cells.min()) < 0 or int(cells.max()) > 2**31 - 1 or not cells.any():
        raise ValueError("Nimbus needs cell IDs from 1 to 2147483647 with 0 for background.")
    cells = cells.astype(np.uint32, copy=False)
    field = source.astype(np.float32)
    if not (0 <= field.min() < field.max() < np.inf):
        raise ValueError("Nimbus needs nonnegative, finite, nonconstant original marker values.")

    # NumPy <2, as specified by Nimbus 0.0.5, uses a double quantile.
    factor = float(np.quantile(field[field > 0], np.float64(_QUANTILE), method="linear"))
    if not np.isfinite(factor) or factor <= 0:
        raise ValueError("Invalid Nimbus normalization factor.")
    with np.errstate(over="ignore", invalid="ignore"):
        field /= factor
    if not np.isfinite(field).all():
        raise ValueError("Invalid normalized Nimbus intensities.")
    np.clip(field, 0, 1, out=field)

    # Equivalent to find_boundaries(mode='inner', connectivity=1). Mark
    # both sides of a cell-cell edge, retaining the outside image border.
    inner = cells > 0
    for axis in (0, 1):
        view = cells.swapaxes(0, axis)
        keep = inner.swapaxes(0, axis)
        same = view[1:] == view[:-1]
        keep[1:] &= same
        keep[:-1] &= same
    # The release uses half-scale bilinear marker samples and nearest masks.
    pairs = field[:, ::2] + field[:, 1::2]
    marker = (pairs[::2] + pairs[1::2]) * 0.25
    mask = inner[::2, ::2]
    if not mask.any():
        raise ValueError("No Nimbus cell interior survives erosion and half-scale sampling.")
    prepared = np.stack((marker, mask), axis=0)
    metadata = {
        "axes": "YX",
        "shape_yx": list(source.shape),
        "source_dtype": source.dtype.str,
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "labels_uint32_sha256": hashlib.sha256(cells).hexdigest(),
        "normalization_scope": "single-complete-field",
        "quantile": _QUANTILE,
        "normalization_value": factor,
        "positive_pixels": int(np.count_nonzero(source)),
        "model_shape_yx": list(marker.shape),
        "model_interior_pixels": int(mask.sum()),
        "model_interior_objects": int(np.unique(cells[::2, ::2][mask]).size),
    }
    return prepared, cells, metadata


def _score_field(torch, verified, prepared, check):
    from .zoo_nimbus_network import forward

    inputs = torch.from_numpy(prepared[None])

    def view(x):
        check()
        prediction = forward(verified, x, check)
        if (
            not isinstance(prediction, torch.Tensor)
            or prediction.device.type != "cpu"
            or prediction.dtype != torch.float32
            or prediction.shape != (1, 1, *x.shape[2:])
            or not torch.isfinite(prediction).all()
            or prediction.min() < 0
            or prediction.max() > 1
        ):
            raise ValueError("Invalid Nimbus prediction.")
        return prediction[0, 0].numpy()

    # All four rotation lambdas in release 0.0.5 capture the final k=3.
    # Evaluate that deterministic view once, then retain its four positions
    # in the float32 reduction. Two axis flips each contribute once.
    rotated = np.rot90(view(torch.rot90(inputs, 3, (2, 3))), -3)
    vertical = np.flip(view(inputs.flip(2)), 0)
    horizontal = np.flip(view(inputs.flip(3)), 1)
    views = np.stack((rotated,) * 4 + (vertical, horizontal))
    scores = np.mean(views, axis=0, dtype=np.float32)
    return scores.repeat(2, axis=0).repeat(2, axis=1)


def _aggregate(cells, field):
    if (
        type(field) is not np.ndarray
        or field.shape != cells.shape
        or field.dtype != np.float32
        or not (0 <= field.min() <= field.max() <= 1)
    ):
        raise ValueError("Invalid Nimbus score field.")
    # Compact only for reduction. Sparse IDs must not allocate up to max(ID).
    ids, inverse, counts = np.unique(cells.ravel(), return_inverse=True, return_counts=True)
    sums = np.bincount(inverse, weights=field.ravel())
    start = int(ids[0] == 0)
    means = sums[start:] / counts[start:]
    return (
        np.frombuffer(ids[start:].tobytes(), dtype=np.uint32),
        np.frombuffer(means.tobytes(), dtype=np.float64),
    )


def predict(
    content_bytes: bytes,
    raw: np.ndarray,
    labels: np.ndarray,
    *,
    marker: str,
    single_field_dataset: bool,
    cancel_check: Callable[[], bool | None] | None = None,
) -> NimbusScores:
    """Return unthresholded scores in ascending original ID order. CPU only."""
    from . import instanseg_backend as runtime

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("Nimbus scoring cancelled.")

    check()
    if single_field_dataset is not True:
        raise ValueError("Declare one complete field as the entire Nimbus normalization dataset.")
    if (
        type(marker) is not str
        or not 1 <= len(marker) <= 96
        or marker != marker.strip()
        or not marker.isprintable()
        or not any(c.isalnum() for c in marker)
        or any(c in marker for c in "/\\")
    ):
        raise ValueError("Declare one original Nimbus marker name without paths.")
    if (
        type(content_bytes) is not bytes
        or len(content_bytes) != MODEL.bytes
        or hashlib.sha256(content_bytes).hexdigest() != MODEL.sha256
    ):
        raise ValueError("Nimbus V1 requires the exact published size and SHA-256.")
    check()
    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU model worker is busy.")
    try:
        prepared, cells, metadata = _prepare(raw, labels)
        check()
        torch, identity = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch):
            field = _score_field(torch, content_bytes, prepared, check)
        check()
        ids, scores = _aggregate(cells, field)
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    metadata.update(
        marker=marker,
        model=MODEL.profile_id,
        model_sha256=MODEL.sha256,
        model_revision=_REVISION,
        implementation="Loci native Nimbus V1",
        reference_release="Nimbus-Inference 0.0.5",
        model_source=MODEL.url,
        model_terms=MODEL.terms,
        runtime=identity,
        normalization="positive pixels, linear quantile, clip [0,1]",
        sampling="half-scale linear marker, nearest inner mask and nearest score return",
        tta=["rot270"] * 4 + ["flip_y", "flip_x"],
        aggregation="mean over original cell pixels, float64",
        object_count=int(ids.size),
        object_ids_sha256=hashlib.sha256(ids).hexdigest(),
        scores_sha256=hashlib.sha256(scores).hexdigest(),
    )
    return NimbusScores(ids, scores, metadata)
