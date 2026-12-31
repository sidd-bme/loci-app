"""Fixed CPU networks for nuclear candidates in declared brightfield H&E.

This numerical API has no source or path authority. Callers bind the level-zero
selection, stain declaration, source fingerprint and native affine separately.
RGB sample order is fixed. No stain, cell type or biological channel inference.
"""

from __future__ import annotations

import hashlib
import io
import math
from collections.abc import Callable
from dataclasses import dataclass
from types import MappingProxyType
from zipfile import ZipFile

import numpy as np

MIN_SIDE, MAX_SIDE = 128, 1024
MIN_SPACING_UM, MAX_SPACING_UM = 0.2, 0.5
INSTANSEG_UM = 0.5
# Include the full receptive field on either side of a core. Both networks
# have a 16-pixel lattice, so every context starts at the same pooling phase.
CORE, HALO = 256, 112
STARDIST = "stardist-2d-versatile-he"
INSTANSEG = "instanseg-brightfield-nuclei"
DEPENDENCIES = {
    STARDIST: {"h5py": "3.16.0", "scikit-image": "0.26.0"},
    INSTANSEG: {"scipy": "1.18.1"},
}
Check = Callable[[], None]


@dataclass(frozen=True, slots=True)
class Profile:
    profile_id: str
    artifact_id: str
    name: str
    version: str
    terms: str
    url: str
    rdf_url: str
    bytes: int
    sha256: str
    member: str
    member_bytes: int
    member_sha256: str
    processing: str
    domain: str = "Candidate nuclei in calibrated brightfield H&E tissue sections (RGB)"

    @property
    def filename(self) -> str:
        return self.url.rsplit("/", 1)[1]


MODELS = MappingProxyType(
    {
        model.profile_id: model
        for model in (
            Profile(
                STARDIST,
                "2D_versatile_he",
                "StarDist versatile H&E",
                "0.1",
                "BSD-3-Clause",
                "https://github.com/stardist/stardist-models/releases/download/v0.1/"
                "python_2D_versatile_he.zip",
                "https://github.com/stardist/stardist/blob/"
                "5f21cc938cdd94a7bce6f5b63d0a95d826a75f14/stardist/models/__init__.py",
                5_294_730,
                "f1696ef0631bd7e1c0e5c0d3017e2b4c6a95e284c6aab9c22fc2f08317817b28",
                "weights_best.h5",
                5_774_704,
                "ce23a21f09511132c51e2c7b077054355b6b0c1cbece61066dd280054ee7178f",
                "Native resolution, joint RGB 1–99.8 percentiles and 32-ray polygons with "
                "global overlap suppression. Coarser sampling can miss many nuclei. "
                "MoNuSeg training data have noncommercial terms.",
            ),
            Profile(
                INSTANSEG,
                "brightfield_nuclei",
                "InstanSeg brightfield nuclei",
                "0.1.1",
                "Apache-2.0",
                "https://github.com/instanseg/instanseg/releases/download/"
                "instanseg_models_v0.1.1/brightfield_nuclei.zip",
                "https://github.com/instanseg/instanseg/blob/414fbc9e8039c1d049cc27871d66409084ded21c/"
                "instanseg/bioimageio_models/model-index.json",
                15_054_316,
                "427aa9cfe961b6d0012e2abf6befc6a9f76398db5d28dc2302ad911327d1c448",
                "instanseg.pt",
                15_792_317,
                "0c724da169d507d8dd2e206ad3675a0b1566824eee6e20ad9a0ba916311d9dd0",
                "0.5 µm/px working grid, 0.1–99.9 percentiles per RGB sample, embedding "
                "and seed maps with global overlap merging. Native nuclear labels only.",
            ),
        )
    }
)


def validate_grid(model_id: str, image_yxrgb: np.ndarray, *, spacing_yx_um) -> dict:
    """Plan a pixel-centred, extent-preserving transform for a native field."""
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Unknown H&E nuclei model")
    if (
        not isinstance(image_yxrgb, np.ndarray)
        or np.ma.isMaskedArray(image_yxrgb)
        or image_yxrgb.ndim != 3
        or image_yxrgb.shape[-1] != 3
        or image_yxrgb.dtype != np.uint8
    ):
        raise ValueError("H&E requires native uint8 YX RGB, 128–1024 pixels per side")
    return plan_grid(model_id, image_yxrgb.shape[:2], spacing_yx_um=spacing_yx_um)


def plan_grid(model_id: str, shape_yx, *, spacing_yx_um) -> dict:
    """Check the same transform before reading pixels and on offline study reopen."""
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Unknown H&E nuclei model")
    if len(shape_yx) != 2 or any(
        type(n) is not int or not MIN_SIDE <= n <= MAX_SIDE for n in shape_yx
    ):
        raise ValueError("H&E requires native uint8 YX RGB, 128–1024 pixels per side")
    if (
        not isinstance(spacing_yx_um, (tuple, list))
        or len(spacing_yx_um) != 2
        or any(
            isinstance(v, bool)
            or not isinstance(v, (float, int, np.integer, np.floating))
            or not MIN_SPACING_UM <= v <= MAX_SPACING_UM
            for v in spacing_yx_um
        )
    ):
        raise ValueError("Supply calibrated Y and X spacing in the range 0.2–0.5 µm/px")
    spacing = list(map(float, spacing_yx_um))
    if max(spacing) > 1.05 * min(spacing):
        raise ValueError("H&E requires near-square pixels (maximum spacing ratio 1.05)")
    native = list(shape_yx)
    target = INSTANSEG_UM if model_id == INSTANSEG else None
    working = (
        native.copy()
        if target is None
        else [round(n * s / target) for n, s in zip(native, spacing, strict=True)]
    )
    if min(working) < 64:
        raise ValueError("Select at least 64 working pixels per side at 0.5 µm/px")
    step = [n / w for n, w in zip(native, working, strict=True)]
    padded = [math.ceil(w / 16) * 16 for w in working]
    return {
        "native_shape_yx": native,
        "spacing_yx_um": spacing,
        "target_um_per_pixel": target,
        "working_shape_yx": working,
        "working_spacing_yx_um": [s * k for s, k in zip(spacing, step, strict=True)],
        "working_to_native_step_yx": step,
        "working_to_native_offset_yx": [(k - 1) / 2 for k in step],
        "input_resampling": "none" if native == working else "bilinear-align-corners-false",
        "label_resampling": "none" if native == working else "nearest-pixel-centre",
        "reflect_bottom_right_yx": [p - w for p, w in zip(padded, working, strict=True)],
        "padded_shape_yx": padded,
        "tile_core": CORE,
        "tile_halo": HALO,
        "tile_count_yx": [math.ceil(p / CORE) for p in padded],
    }


def _weights(profile: Profile, checkpoint: bytes) -> bytes:
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != profile.bytes
        or hashlib.sha256(checkpoint).hexdigest() != profile.sha256
    ):
        raise ValueError("H&E model archive size or SHA-256 mismatch")
    with ZipFile(io.BytesIO(checkpoint)) as archive:
        member = archive.getinfo(profile.member)
        if member.file_size != profile.member_bytes:
            raise ValueError("Wrong H&E model member size")
        return archive.read(member)


def verify_payload(profile_id: str, weights: bytes) -> None:
    """Check the actual in-memory member immediately before numeric parsing."""
    profile = MODELS[profile_id]
    if (
        type(weights) is not bytes
        or len(weights) != profile.member_bytes
        or hashlib.sha256(weights).hexdigest() != profile.member_sha256
    ):
        raise ValueError("H&E numeric payload SHA-256 mismatch")


def _prepare(torch, image, grid, model_id):
    data = torch.from_numpy(image.transpose(2, 0, 1).astype(np.float32, order="C"))[None]
    if grid["native_shape_yx"] != grid["working_shape_yx"]:
        data = torch.nn.functional.interpolate(
            data, size=grid["working_shape_yx"], mode="bilinear", align_corners=False
        )
    rgb = data.numpy()
    joint = model_id == STARDIST
    params = normalization(model_id, [], [])
    bounds, eps = params["percentiles"], params["epsilon"]
    lo, hi = np.percentile(rgb, bounds, axis=None if joint else (2, 3), keepdims=True)
    lo, hi = lo.astype(np.float32), hi.astype(np.float32)
    if np.any(hi <= lo) or (joint and not np.any(np.ptp(rgb, axis=(2, 3)))):
        raise ValueError("H&E field lacks contrast in the model normalization window")
    rgb -= lo
    rgb /= hi - lo + np.float32(eps)
    if params["clip"]:
        data.clamp_(*params["clip"])
    dy, dx = grid["reflect_bottom_right_yx"]
    params.update(low=lo.ravel().tolist(), high=hi.ravel().tolist())
    return torch.nn.functional.pad(data, (0, dx, 0, dy), mode="reflect"), params


def normalization(model_id, low, high):
    joint = model_id == STARDIST
    return {
        "axes": "YXRGB" if joint else "YX per RGB sample",
        "percentiles": [1, 99.8] if joint else [0.1, 99.9],
        "low": low,
        "high": high,
        "epsilon": 1e-20 if joint else 1e-6,
        "clip": None if joint else [-2, 3],
    }


def _dense(torch, data, network, stride, check: Check):
    """Each core owns disjoint outputs. Only the dense maps cross tile boundaries."""
    height, width = data.shape[-2:]
    output = data.new_empty((33 if stride == 2 else 5, height // stride, width // stride))
    for y in range(0, height, CORE):
        for x in range(0, width, CORE):
            check()
            y0, x0 = max(y - HALO, 0), max(x - HALO, 0)
            y1, x1 = min(y + CORE, height), min(x + CORE, width)
            tile = data[..., y0 : y1 + HALO, x0 : x1 + HALO].contiguous()
            features = network(tile)[0]
            expected = (output.shape[0], tile.shape[-2] // stride, tile.shape[-1] // stride)
            if features.shape != expected or features.dtype != torch.float32:
                raise ValueError("Unexpected H&E network tensor dimensions or type")
            output[:, y // stride : y1 // stride, x // stride : x1 // stride] = features[
                :,
                (y - y0) // stride : (y1 - y0) // stride,
                (x - x0) // stride : (x1 - x0) // stride,
            ]
    if not torch.isfinite(output).all():
        raise ValueError("Non-finite H&E network output")
    return output


def _native_labels(labels: np.ndarray, grid: dict) -> np.ndarray:
    if labels.dtype != np.uint32 or list(labels.shape) != grid["working_shape_yx"]:
        raise ValueError("Invalid H&E instance label grid")
    if grid["native_shape_yx"] != grid["working_shape_yx"]:
        # Integer form of floor((i + 0.5) * working / native). No class interpolation.
        iy, ix = (
            (2 * np.arange(n) + 1) * w // (2 * n)
            for n, w in zip(grid["native_shape_yx"], labels.shape, strict=True)
        )
        labels = labels[np.ix_(iy, ix)]
    return np.ascontiguousarray(labels)


def predict(
    model_id: str,
    checkpoint: bytes,
    image_yxrgb: np.ndarray,
    *,
    spacing_yx_um,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict:
    """Return uint32 YX labels on the input grid. Zero is background, IDs may have gaps."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("H&E prediction cancelled")

    check()
    grid = validate_grid(model_id, image_yxrgb, spacing_yx_um=spacing_yx_um)
    profile = MODELS[model_id]
    payload = _weights(profile, checkpoint)
    check()
    source = np.array(image_yxrgb, copy=True, order="C")
    from . import instanseg_backend as runtime

    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The CPU nuclei worker is busy")
    try:
        torch, identity = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            data, normalization = _prepare(torch, source, grid, model_id)
            check()
            if model_id == STARDIST:
                from . import zoo_histology_star as backend
            else:
                from . import zoo_histology_instanseg as backend
            network, decode, versions = backend.build(torch, payload)
            if versions != DEPENDENCIES[model_id]:
                raise ValueError("H&E requires the pinned numerical libraries.")
            dense = _dense(torch, data, network, backend.STRIDE, check)
            check()
            working, parameters = decode(dense, grid["working_shape_yx"], check)
            labels = _native_labels(working, grid)
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    labels.flags.writeable = False
    count = int(np.count_nonzero(np.unique(labels)))
    pixels = int(np.count_nonzero(labels))
    identity["versions"].update(versions)
    receipt = prediction_receipt(
        profile,
        identity,
        hashlib.sha256(source).hexdigest(),
        grid,
        normalization,
        parameters,
        hashlib.sha256(labels).hexdigest(),
        count,
        pixels,
    )
    check()
    return {"labels": labels, "count": count, "receipt": receipt}


def prediction_receipt(
    profile, identity, input_sha256, grid, normalization, parameters, labels_sha256, count, pixels
):
    return {
        "schema": "loci.histology-nuclei/v1",
        "profile_id": profile.profile_id,
        "artifact_id": profile.artifact_id,
        "version": profile.version,
        "archive_sha256": profile.sha256,
        "model_url": profile.url,
        "registry": profile.rdf_url,
        "terms": profile.terms,
        "weights_member": profile.member,
        "weights_sha256": profile.member_sha256,
        "runtime": identity,
        "input_axes": "YXS",
        "samples": ["R", "G", "B"],
        "stain_inference": "none",
        "input_dtype": "uint8",
        "input_sha256": input_sha256,
        "grid": grid,
        "normalization": normalization,
        "parameters": parameters,
        "output_axes": "YX",
        "output_dtype": "uint32",
        "output": "candidate nuclei",
        "labels_sha256": labels_sha256,
        "count": count,
        "foreground_pixels": pixels,
        "foreground_area_um2": pixels * math.prod(grid["spacing_yx_um"]),
    }
