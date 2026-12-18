"""Bounded, pinned CPU backend for InstanSeg fluorescence (nuclei and cells).

This module runs the exact official ``fluorescence_nuclei_and_cells`` 0.1.1
TorchScript archive (Apache-2.0) on registered native ``CYX`` fluorescence
planes using the locked PyTorch/torchvision runtime bundled in Loci's engine.

Security and scientific invariants:
- No network downloads, no arbitrary ``pickle``/``torch.load`` calls, and no
  unverified model paths. Only the exact pinned ZIP archive and verified
  in-memory ``instanseg.pt`` payload may be passed to ``torch.jit.load``.
- Explicit ``CYX`` input axes and ``YX`` output axes; never guesses channel
  order or biological stains.
- Distinguishes the model's ``0.5 µm/px`` reference scale from native
  acquisition calibration; never invents physical calibration when absent.
- Returns BOTH immutable ``uint32`` label arrays (``nuclei`` and ``cells``)
  with independent layer-local namespaces (never equating IDs across layers).
- Serializes execution to one bounded CPU inference at a time per worker and
  checks cooperative cancellation across verification, preprocessing, model
  loading, inference and output sealing.
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import platform
import stat
import tempfile
import threading
import warnings
from collections.abc import Callable, Mapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from functools import wraps
from pathlib import Path
from types import MappingProxyType
from typing import Any, Literal
from zipfile import BadZipFile, ZipFile

import numpy as np

from .cellpose_backend import _default_model_home
from .instanseg_spec import (
    ARCHIVE_MEMBERS,
    ARCHIVE_NAME,
    ARCHIVE_SHA256,
    ARCHIVE_SIZE,
    ARTIFACT_ID,
    COMPARTMENT_NAMESPACES,
    EXPECTED_TORCH_GIT_VERSION,
    MAX_CHANNELS,
    MAX_EXACT_FLOAT32_LABEL,
    MAX_INPUT_ELEMENTS,
    MAX_PIXELS,
    MAX_SIDE,
    MAX_WORKING_PIXELS,
    MIN_CHANNELS,
    MIN_SIDE,
    MODEL_DEFAULT_ATTRIBUTES,
    MODEL_ID,
    MODEL_LICENSE,
    MODEL_REFERENCE_PIXEL_SIZE_UM,
    MODEL_SOURCE_URL,
    MODEL_VERSION,
    NORMALIZATION_EPS,
    PERCENTILE_HIGH,
    PERCENTILE_LOW,
    PUBLICATION_DOI,
    RECEIPT_SCHEMA,
    REQUIRED_RUNTIME_VERSIONS,
    STORE_DIRNAME,
    TRAINING_DATA_LINEAGE,
    WEIGHTS_MEMBER,
    WEIGHTS_SHA256,
    WEIGHTS_SIZE,
    expected_parameters,
    instanseg_profile,
    runtime_metadata_status,
    validate_instanseg_grid,
    validate_receipt,
)

__all__ = [
    "ARCHIVE_MEMBERS",
    "ARCHIVE_NAME",
    "ARCHIVE_SHA256",
    "ARCHIVE_SIZE",
    "ARTIFACT_ID",
    "COMPARTMENT_NAMESPACES",
    "EXPECTED_TORCH_GIT_VERSION",
    "InstanSegCompartmentLayer",
    "InstanSegInference",
    "MAX_CHANNELS",
    "MAX_INPUT_ELEMENTS",
    "MAX_PIXELS",
    "MAX_SIDE",
    "MAX_WORKING_PIXELS",
    "MIN_CHANNELS",
    "MIN_SIDE",
    "MODEL_ID",
    "MODEL_REFERENCE_PIXEL_SIZE_UM",
    "MODEL_VERSION",
    "RECEIPT_SCHEMA",
    "REQUIRED_RUNTIME_VERSIONS",
    "WEIGHTS_SHA256",
    "WEIGHTS_SIZE",
    "install_instanseg_model",
    "instanseg_profile",
    "instanseg_status",
    "run_instanseg",
    "validate_instanseg_grid",
    "validate_receipt",
]

CancelCheck = Callable[[], object]
_HASH_CHUNK_BYTES = 1024 * 1024
_EXECUTION_LOCK = threading.Lock()
_ID_SEMANTICS = (
    "Layer-local positive uint32 instance IDs (0 is background). "
    "Numeric IDs in nuclei and cells are independent and must not be equated across layers."
)


@dataclass(frozen=True, slots=True)
class InstanSegCompartmentLayer:
    """One immutable native YX instance-label plane with layer-local IDs."""

    compartment: Literal["nuclei", "cells"]
    output_channel: int
    id_namespace: str
    axes: Literal["YX"]
    labels: np.ndarray
    sha256: str
    instance_count: int
    foreground_pixels: int
    min_instance_id: int | None
    max_instance_id: int | None

    def summary(self) -> dict[str, Any]:
        return {
            "compartment": self.compartment,
            "output_channel": self.output_channel,
            "id_namespace": self.id_namespace,
            "axes": self.axes,
            "shape_yx": [int(self.labels.shape[0]), int(self.labels.shape[1])],
            "dtype": "uint32",
            "sha256": self.sha256,
            "instance_count": self.instance_count,
            "foreground_pixels": self.foreground_pixels,
            "min_instance_id": self.min_instance_id,
            "max_instance_id": self.max_instance_id,
        }


@dataclass(frozen=True, slots=True)
class InstanSegInference:
    """Unadopted InstanSeg fluorescence output on the native YX acquisition grid."""

    nuclei: InstanSegCompartmentLayer
    cells: InstanSegCompartmentLayer
    receipt: Mapping[str, Any]


def _sha256(data: bytes | memoryview) -> str:
    return hashlib.sha256(data).hexdigest()


def _check_cancel(cancel_check: CancelCheck | None) -> None:
    if cancel_check is not None and cancel_check():
        raise InterruptedError("InstanSeg inference cancelled.")


def _path_free_io(operation: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(operation)
    def guarded(*args: Any, **kwargs: Any) -> Any:
        try:
            return operation(*args, **kwargs)
        except (InterruptedError, TimeoutError, TypeError, ValueError):
            raise
        except OSError:
            raise ValueError("InstanSeg could not access its managed local model files.") from None

    return guarded


def _store(*, create: bool = False) -> Path:
    home = _default_model_home()
    folder = home / STORE_DIRNAME
    if create:
        home.mkdir(parents=True, exist_ok=True)
        folder.mkdir(mode=0o700, exist_ok=True)
        with suppress(OSError):
            folder.chmod(0o700)
    if folder.is_symlink():
        raise ValueError("InstanSeg requires a regular local model directory.")
    return folder


def _file_identity(info: os.stat_result) -> tuple[int, int, int, int, int]:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _read_exact_regular_file(
    path: Path,
    exact_size: int,
    *,
    cancel_check: CancelCheck | None = None,
) -> bytes:
    _check_cancel(cancel_check)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    if os.name == "nt":
        from .windows_files import open_path

        fd = open_path(path)
    else:
        fd = os.open(path, flags)
    with os.fdopen(fd, "rb") as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size != exact_size:
            raise ValueError("Unexpected InstanSeg archive file size or type.")
        chunks: list[bytes] = []
        total = 0
        while True:
            _check_cancel(cancel_check)
            chunk = stream.read(min(_HASH_CHUNK_BYTES, exact_size - total + 1))
            if not chunk:
                break
            total += len(chunk)
            if total > exact_size:
                raise ValueError("InstanSeg archive grew while reading.")
            chunks.append(chunk)
        after = os.fstat(stream.fileno())
        if total != exact_size or _file_identity(after) != _file_identity(before):
            raise ValueError("InstanSeg archive changed while reading.")
    return b"".join(chunks)


def _verify_archive_bytes(
    data: bytes,
    *,
    cancel_check: CancelCheck | None = None,
) -> bytes:
    """Verify full-archive digest and every pinned member; return instanseg.pt bytes."""
    _check_cancel(cancel_check)
    if len(data) != ARCHIVE_SIZE or _sha256(data) != ARCHIVE_SHA256:
        raise ValueError(
            "Select the exact official fluorescence_nuclei_and_cells.zip "
            "from release instanseg_models_v0.1.1."
        )
    try:
        with ZipFile(io.BytesIO(data)) as bundle:
            names = bundle.namelist()
            if len(names) != len(ARCHIVE_MEMBERS) or set(names) != set(ARCHIVE_MEMBERS):
                raise ValueError("Unexpected archive member set in InstanSeg model ZIP.")
            weights_bytes: bytes | None = None
            for member_name, (expected_size, expected_sha) in ARCHIVE_MEMBERS.items():
                _check_cancel(cancel_check)
                info = bundle.getinfo(member_name)
                if info.file_size != expected_size:
                    raise ValueError("Unexpected InstanSeg archive member size.")
                payload = bundle.read(info)
                if len(payload) != expected_size or _sha256(payload) != expected_sha:
                    raise ValueError("Unexpected InstanSeg archive member digest.")
                if member_name == WEIGHTS_MEMBER:
                    weights_bytes = payload
    except BadZipFile:
        raise ValueError("Corrupted InstanSeg model ZIP archive.") from None
    if weights_bytes is None or len(weights_bytes) != WEIGHTS_SIZE:
        raise ValueError("Missing verified InstanSeg TorchScript weights.")
    return weights_bytes


def _publish(name: str, data: bytes) -> None:
    folder = _store(create=True)
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            prefix=".instanseg-import-",
            dir=folder,
            delete=False,
        ) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, folder / name)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def instanseg_status(*, verify_model: bool = True) -> dict[str, Any]:
    """Return offline, path-free setup and runtime readiness without importing Torch."""
    runtime = runtime_metadata_status()
    model_present = False
    model_ready = False
    with suppress(OSError, ValueError):
        archive_path = _store(create=False) / ARCHIVE_NAME
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        if os.name == "nt":
            from .windows_files import open_path

            fd = open_path(archive_path)
        else:
            fd = os.open(archive_path, flags)
        try:
            info = os.fstat(fd)
            model_present = stat.S_ISREG(info.st_mode)
            size_ok = model_present and info.st_size == ARCHIVE_SIZE
        finally:
            os.close(fd)
        if size_ok:
            if verify_model:
                data = _read_exact_regular_file(archive_path, ARCHIVE_SIZE)
                _verify_archive_bytes(data)
                model_ready = True
            else:
                model_ready = False
    return {
        "model_id": MODEL_ID,
        "artifact_id": ARTIFACT_ID,
        "model_version": MODEL_VERSION,
        "runtime_ready": runtime["ready"],
        "model_present": model_present,
        "model_ready": model_ready,
        "ready": bool(runtime["ready"] and model_ready),
        "runtime": runtime,
        "archive_name": ARCHIVE_NAME,
        "archive_sha256": ARCHIVE_SHA256,
        "archive_bytes": ARCHIVE_SIZE,
        "weights_sha256": WEIGHTS_SHA256,
        "weights_bytes": WEIGHTS_SIZE,
        "model_reference_pixel_size_um": MODEL_REFERENCE_PIXEL_SIZE_UM,
        "min_channels": MIN_CHANNELS,
        "max_channels": MAX_CHANNELS,
        "min_shape_yx": [MIN_SIDE, MIN_SIDE],
        "max_shape_yx": [MAX_SIDE, MAX_SIDE],
        "max_pixels": MAX_PIXELS,
        "max_working_pixels": MAX_WORKING_PIXELS,
    }


@_path_free_io
def install_instanseg_model(
    archive_path: str | Path,
    *,
    cancel_check: CancelCheck | None = None,
) -> dict[str, Any]:
    """Atomically install the verified official InstanSeg fluorescence 0.1.1 archive."""
    _check_cancel(cancel_check)
    if not isinstance(archive_path, (str, Path)) or not str(archive_path):
        raise TypeError("archive_path must be a non-empty string or Path.")
    source = Path(archive_path)
    if not source.is_absolute():
        raise ValueError(
            "Select an absolute path to the official fluorescence_nuclei_and_cells.zip."
        )
    if source.is_symlink():
        raise ValueError("The InstanSeg archive source must not be a symbolic link.")
    data = _read_exact_regular_file(source, ARCHIVE_SIZE, cancel_check=cancel_check)
    _verify_archive_bytes(data, cancel_check=cancel_check)
    _check_cancel(cancel_check)
    if os.name == "nt":
        from .windows_files import managed_directory, staged_file

        with (
            managed_directory(_store(), create=True) as store,
            staged_file(
                store.fd,
                ARCHIVE_NAME,
                replace=True,
                expected=(ARCHIVE_SIZE, ARCHIVE_SHA256),
                check=lambda: _check_cancel(cancel_check),
            ) as fd,
            os.fdopen(fd, "wb", closefd=False) as stream,
        ):
            stream.write(data)
    else:
        _publish(ARCHIVE_NAME, data)
    return instanseg_status(verify_model=True)


def _import_and_verify_runtime() -> tuple[Any, dict[str, Any]]:
    status = runtime_metadata_status()
    if status["unsafe_override_present"]:
        raise ValueError("Unsafe PyTorch serialization override is present in the environment.")
    from . import cpu_torch

    required = status["required"]
    if not status["exact"]:
        raise ValueError(
            "InstanSeg requires the locked engine runtime "
            f"(torch=={required['torch']}, "
            f"torchvision=={required['torchvision']}, "
            f"numpy=={required['numpy']})."
        )
    try:
        import torch
        import torchvision
    except (ImportError, OSError) as exc:
        raise ValueError("The locked engine PyTorch runtime could not be imported.") from exc
    loaded = {
        "torch": str(torch.__version__),
        "torchvision": str(torchvision.__version__),
        "numpy": str(np.__version__),
    }
    if (
        loaded != cpu_torch.versions(required, cpu_torch.local_pair())
        or torch.version.cuda is not None
        or torch.version.git_version != EXPECTED_TORCH_GIT_VERSION
    ):
        raise ValueError("Loaded PyTorch runtime differs from the pinned engine versions.")
    config_sha = _sha256(torch.__config__.show().encode("utf-8"))
    return torch, {
        "versions": loaded,
        "python_version": platform.python_version(),
        "platform": platform.platform(),
        "machine": platform.machine(),
        "torch_git_version": torch.version.git_version,
        "torch_build_configuration_sha256": config_sha,
        "device": "cpu",
        "intra_op_threads": 1,
        "deterministic_algorithms": True,
        "autocast": False,
    }


@contextmanager
def _torch_cpu_execution(torch: Any):
    previous_threads = torch.get_num_threads()
    previous_deterministic = torch.are_deterministic_algorithms_enabled()
    previous_warn_only = torch.is_deterministic_algorithms_warn_only_enabled()
    try:
        torch.set_num_threads(1)
        torch.use_deterministic_algorithms(True)
        with torch.inference_mode(), torch.autocast(device_type="cpu", enabled=False):
            yield
    finally:
        torch.use_deterministic_algorithms(previous_deterministic, warn_only=previous_warn_only)
        torch.set_num_threads(previous_threads)


def _load_verified_torchscript(
    torch: Any,
    weights_bytes: bytes,
    *,
    cancel_check: CancelCheck | None = None,
) -> Any:
    _check_cancel(cancel_check)
    if len(weights_bytes) != WEIGHTS_SIZE or _sha256(weights_bytes) != WEIGHTS_SHA256:
        raise ValueError("Verified InstanSeg TorchScript payload mismatch before load.")
    model = torch.jit.load(io.BytesIO(weights_bytes), map_location="cpu")
    model.eval()
    for attr_name, expected in MODEL_DEFAULT_ATTRIBUTES.items():
        if not hasattr(model, attr_name):
            raise ValueError(f"InstanSeg TorchScript model is missing attribute: {attr_name}")
        actual = getattr(model, attr_name)
        if isinstance(expected, float):
            if not isinstance(actual, (int, float)) or not math.isclose(
                float(actual), expected, rel_tol=0.0, abs_tol=1e-7
            ):
                raise ValueError(f"Unexpected InstanSeg TorchScript attribute: {attr_name}")
        elif actual != expected:
            raise ValueError(f"Unexpected InstanSeg TorchScript attribute: {attr_name}")
    _check_cancel(cancel_check)
    return model


def _preprocess_planes(
    torch: Any,
    snapshot_cyx: np.ndarray,
    grid: Mapping[str, Any],
    *,
    cancel_check: CancelCheck | None = None,
) -> tuple[np.ndarray, list[list[float]]]:
    """Optionally resample calibrated planes, then apply rdf.yaml per-channel scale_range."""
    _check_cancel(cancel_check)
    working = snapshot_cyx.astype(np.float32, copy=True)
    if grid["resampled_for_inference"]:
        tensor = torch.from_numpy(working).unsqueeze(0)
        resampled = torch.nn.functional.interpolate(
            tensor,
            scale_factor=tuple(grid["scale_factor_yx"]),
            mode="bilinear",
            align_corners=False,
        )
        working = np.ascontiguousarray(resampled.squeeze(0).cpu().numpy(), dtype=np.float32)
        if list(working.shape[1:]) != grid["working_shape_yx"]:
            raise ValueError("Resampled InstanSeg working plane shape disagreed with grid plan.")
        if not np.isfinite(working).all():
            raise ValueError("Resampled InstanSeg input contains non-finite values.")

    windows: list[list[float]] = []
    eps = np.float32(NORMALIZATION_EPS)
    for channel in range(working.shape[0]):
        _check_cancel(cancel_check)
        plane = working[channel]
        with np.errstate(over="ignore", invalid="ignore", divide="ignore"):
            lo, hi = np.percentile(plane, [PERCENTILE_LOW, PERCENTILE_HIGH])
            lo32 = np.float32(lo)
            hi32 = np.float32(hi)
            span = hi32 - lo32
            denom = span + eps
            if (
                not math.isfinite(float(lo))
                or not math.isfinite(float(hi))
                or not np.isfinite(span)
                or span < np.float32(0.0)
                or not np.isfinite(denom)
                or denom <= np.float32(0.0)
            ):
                raise ValueError("InstanSeg channel percentile normalization window is invalid.")
            normalized = (plane - lo32) / denom
            if not np.isfinite(normalized).all():
                raise ValueError("InstanSeg normalized float32 channel contains non-finite values.")
        working[channel] = normalized
        windows.append([float(lo), float(hi)])
    return np.ascontiguousarray(working[None, ...], dtype=np.float32), windows


def _seal_compartment_layer(
    plane: np.ndarray,
    compartment: Literal["nuclei", "cells"],
    output_channel: int,
    expected_shape_yx: list[int],
) -> InstanSegCompartmentLayer:
    if plane.ndim != 2 or list(plane.shape) != expected_shape_yx:
        raise ValueError(f"InstanSeg {compartment} output shape disagreed with native YX grid.")
    if not np.isfinite(plane).all():
        raise ValueError(f"InstanSeg {compartment} output contains non-finite values.")
    if plane.size:
        min_val = float(plane.min())
        max_val = float(plane.max())
        if min_val < 0.0 or max_val > MAX_EXACT_FLOAT32_LABEL:
            raise ValueError(f"InstanSeg {compartment} output IDs exceed exact integer bounds.")
    if not np.array_equal(plane, np.floor(plane)):
        raise ValueError(f"InstanSeg {compartment} output contains non-integer label values.")
    labels = np.ascontiguousarray(plane, dtype="<u4")
    labels.flags.writeable = False
    digest = _sha256(memoryview(labels).cast("B"))
    nonzero = labels[labels > 0]
    unique_ids = np.unique(nonzero)
    return InstanSegCompartmentLayer(
        compartment=compartment,
        output_channel=output_channel,
        id_namespace=COMPARTMENT_NAMESPACES[compartment],
        axes="YX",
        labels=labels,
        sha256=digest,
        instance_count=int(unique_ids.size),
        foreground_pixels=int(nonzero.size),
        min_instance_id=int(unique_ids[0]) if unique_ids.size else None,
        max_instance_id=int(unique_ids[-1]) if unique_ids.size else None,
    )


def _run_model_forward(
    torch: Any,
    model: Any,
    normalized_bcyx: np.ndarray,
    grid: Mapping[str, Any],
    *,
    cancel_check: CancelCheck | None = None,
) -> np.ndarray:
    _check_cancel(cancel_check)
    # InstanSeg's TorchScript forward clamps its input tensor in-place to [-2, 3].
    # Pass a private contiguous copy so caller/preprocessed snapshots stay untouched.
    input_tensor = torch.from_numpy(np.array(normalized_bcyx, dtype=np.float32, copy=True))
    with warnings.catch_warnings():
        warnings.filterwarnings(
            "ignore",
            message=r"Sparse CSR tensor support is in beta state\..*",
            category=UserWarning,
        )
        raw_output = model(input_tensor)
    _check_cancel(cancel_check)
    if not isinstance(raw_output, torch.Tensor) or raw_output.ndim != 4:
        raise ValueError("InstanSeg model returned an unexpected tensor rank.")
    if raw_output.shape[0] != 1 or raw_output.shape[1] != 2:
        raise ValueError("InstanSeg fluorescence must emit both nuclei and cells planes.")
    if list(raw_output.shape[2:]) != grid["working_shape_yx"]:
        raise ValueError("InstanSeg output spatial dimensions disagreed with the working grid.")
    if grid["resampled_for_inference"]:
        raw_output = torch.nn.functional.interpolate(
            raw_output.to(dtype=torch.float32),
            size=tuple(grid["native_shape_yx"]),
            mode="nearest",
        )
    output_np = np.ascontiguousarray(raw_output.detach().cpu().numpy(), dtype=np.float32)
    _check_cancel(cancel_check)
    return output_np


@_path_free_io
def run_instanseg(
    planes_cyx: np.ndarray,
    *,
    acquisition_pixel_size_um: float | tuple[float, float] | list[float] | None = None,
    cancel_check: CancelCheck | None = None,
) -> InstanSegInference:
    """Run verified CPU InstanSeg inference on a bounded, registered CYX plane.

    Returns both immutable native ``YX`` ``uint32`` label layers (``nuclei`` and
    ``cells``) with independent layer-local namespaces and a validated path-free
    provenance receipt.
    """
    _check_cancel(cancel_check)
    if not isinstance(planes_cyx, np.ndarray):
        raise TypeError("InstanSeg requires a native NumPy CYX array.")
    grid = validate_instanseg_grid(
        planes_cyx.shape,
        planes_cyx.dtype,
        acquisition_pixel_size_um=acquisition_pixel_size_um,
    )
    if not np.isfinite(planes_cyx).all():
        raise ValueError("InstanSeg requires finite native fluorescence values.")

    # Hold an immutable contiguous snapshot for hashing and preprocessing.
    snapshot = np.array(planes_cyx, order="C", copy=True)
    snapshot.flags.writeable = False
    input_sha256 = _sha256(memoryview(snapshot).cast("B"))
    _check_cancel(cancel_check)

    if not _EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("Another InstanSeg inference is already running in this worker.")
    try:
        try:
            archive_bytes = _read_exact_regular_file(
                _store(create=False) / ARCHIVE_NAME,
                ARCHIVE_SIZE,
                cancel_check=cancel_check,
            )
        except OSError:
            raise ValueError(
                "Install the exact official fluorescence_nuclei_and_cells.zip "
                "from release instanseg_models_v0.1.1 before running inference."
            ) from None
        weights_bytes = _verify_archive_bytes(archive_bytes, cancel_check=cancel_check)
        del archive_bytes
        _check_cancel(cancel_check)

        torch, runtime_info = _import_and_verify_runtime()
        with _torch_cpu_execution(torch):
            normalized_bcyx, windows = _preprocess_planes(
                torch, snapshot, grid, cancel_check=cancel_check
            )
            model = _load_verified_torchscript(torch, weights_bytes, cancel_check=cancel_check)
            output_b2yx = _run_model_forward(
                torch, model, normalized_bcyx, grid, cancel_check=cancel_check
            )
        _check_cancel(cancel_check)
    finally:
        _EXECUTION_LOCK.release()

    nuclei = _seal_compartment_layer(output_b2yx[0, 0], "nuclei", 0, grid["native_shape_yx"])
    cells = _seal_compartment_layer(output_b2yx[0, 1], "cells", 1, grid["native_shape_yx"])
    receipt: dict[str, Any] = {
        "schema": RECEIPT_SCHEMA,
        "model_id": MODEL_ID,
        "artifact_id": ARTIFACT_ID,
        "model_version": MODEL_VERSION,
        "model_source": MODEL_SOURCE_URL,
        "model_license": MODEL_LICENSE,
        "training_data_lineage": TRAINING_DATA_LINEAGE,
        "publication_doi": PUBLICATION_DOI,
        "archive_sha256": ARCHIVE_SHA256,
        "archive_bytes": ARCHIVE_SIZE,
        "weights_sha256": WEIGHTS_SHA256,
        "weights_bytes": WEIGHTS_SIZE,
        "archive_members_sha256": {name: digest for name, (_, digest) in ARCHIVE_MEMBERS.items()},
        "runtime": runtime_info,
        "parameters": expected_parameters(grid, windows),
        "shape_cyx": grid["native_shape_cyx"],
        "shape_yx": grid["native_shape_yx"],
        "input_dtype": snapshot.dtype.str,
        "input_planes_sha256": input_sha256,
        "compartments": {
            "nuclei": nuclei.summary(),
            "cells": cells.summary(),
        },
        "cross_layer_id_equivalence": False,
        "id_semantics": _ID_SEMANTICS,
        "adopted": False,
    }
    validate_receipt(
        receipt,
        shape_cyx=snapshot.shape,
        nuclei_labels=nuclei.labels,
        cells_labels=cells.labels,
    )
    _check_cancel(cancel_check)
    return InstanSegInference(
        nuclei=nuclei,
        cells=cells,
        receipt=MappingProxyType(receipt),
    )


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    modes.add_parser("status")
    modes.add_parser("install-model").add_argument("archive")
    args = parser.parse_args()
    if args.mode == "install-model":
        output = install_instanseg_model(args.archive)
    else:
        output = instanseg_status(verify_model=True)
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
