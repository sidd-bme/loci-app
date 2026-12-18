"""Offline restoration of a bounded native Planaria nuclear fluorescence region."""

import hashlib
import io
import math
import os
import stat
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from zipfile import ZipFile

import numpy as np

from . import care_planaria_spec as spec
from . import runtime_windows
from .care_planaria_worker import CPU_PROGRAM
from .method_runtime import _stop_child
from .research_tissue_integration import _native_lifetime
from .tapenade_runtime import (
    PYTHON_SHA256,
    RUNTIME_VERSIONS,
    SITE_SHA256,
    validate_runtime_with_identity,
)

TIMEOUT_SECONDS = 120


@dataclass(frozen=True)
class CarePlanariaRestoration:
    """Dimensionless model location and scale, each a read-only ZYX float32 array."""

    location: np.ndarray
    scale: np.ndarray
    receipt: dict


def _read_regular(path, size):
    with os.fdopen(runtime_windows.open_read(path), "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size != size:
            raise ValueError("Unexpected CARE file size or type.")
        data = file.read(size + 1)
        if len(data) != size:
            raise ValueError("CARE file changed while reading.")
    return data


def verified_archive(model_archive):
    """Return only verified, pinned publisher archive bytes."""
    try:
        archive = _read_regular(model_archive, spec.ARCHIVE_SIZE)
    except OSError:
        raise ValueError("Choose the exact local CSBDeep Planaria model ZIP.") from None
    if hashlib.sha256(archive).hexdigest() != spec.ARCHIVE_SHA256:
        raise ValueError("The selected CARE model archive does not match the pinned SHA-256.")
    return archive


def _materialize_model(archive, directory):
    (directory / "model" / "variables").mkdir(parents=True)
    with ZipFile(io.BytesIO(archive)) as bundle:
        for name, (size, sha256) in spec.MODEL_FILES.items():
            entry = bundle.getinfo(name)
            if entry.file_size != size:
                raise ValueError("Unexpected CARE checkpoint member size.")
            data = bundle.read(entry)
            if hashlib.sha256(data).hexdigest() != sha256:
                raise ValueError("Unexpected CARE checkpoint member identity.")
            (directory / "model" / name).write_bytes(data)


def _execute(python, site, working, check, shape):
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(working),
        "TMPDIR": str(working),
        "LANG": "en_US.UTF-8",
        "CUDA_VISIBLE_DEVICES": "-1",
        "TF_ENABLE_ONEDNN_OPTS": "0",
        "TF_CPP_MIN_LOG_LEVEL": "3",
        "TF_NUM_INTRAOP_THREADS": "2",
        "TF_NUM_INTEROP_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "VECLIB_MAXIMUM_THREADS": "1",
    }
    args = [
        str(python),
        "-I",
        "-B",
        "-S",
        "-X",
        f"pycache_prefix={working / 'pycache'}",
        "-c",
        CPU_PROGRAM,
        str(site),
        str(working),
        str(os.getpid()),
        *map(str, shape),
    ]
    if os.name == "nt":
        return runtime_windows.execute(args, working, env, check, TIMEOUT_SECONDS, "CARE")
    with subprocess.Popen(
        args,
        cwd=working,
        env=env,
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as process:
        try:
            deadline = time.monotonic() + TIMEOUT_SECONDS
            while process.poll() is None:
                check()
                if time.monotonic() >= deadline:
                    raise TimeoutError("CARE CPU inference exceeded its time budget.")
                time.sleep(0.1)
            check()
            if process.returncode:
                raise ValueError("The verified CARE CPU worker could not complete inference.")
        except BaseException:
            _stop_child(process)
            raise


def _decode_output(data, shape=spec.SHAPE_ZYX):
    values = np.frombuffer(data, dtype="<f4").reshape((*shape, 2))
    if not np.isfinite(values).all() or not (values[..., 1] > 0).all():
        raise ValueError("CARE returned invalid location or Laplace scale values.")
    # Store the two semantics as independently immutable, contiguous ZYX arrays.
    return tuple(
        np.frombuffer(values[..., index].tobytes(), dtype="<f4").reshape(shape)
        for index in range(2)
    )


def _array_hash(volume):
    return hashlib.sha256(memoryview(volume).cast("B")).hexdigest()


def run_care_planaria(volume_zyx, model_archive, runtime_directory, *, cancel_check=None):
    """Replay the original hash-pinned demonstration with its v1 receipt."""
    return _restore(volume_zyx, model_archive, runtime_directory, None, cancel_check)


def run_care_planaria_region(
    volume_zyx,
    model_archive,
    runtime_directory,
    *,
    source_shape_zyx,
    origin_zyx,
    source_geometry,
    cancel_check=None,
):
    """Restore one selected native block of low-light Planaria nuclear fluorescence.

    source_geometry is the original full-source ZYX Geometry or None for an
    explicitly uncalibrated voxel grid. origin_zyx locates the first native
    voxel of this crop. The caller binds the source fingerprint, series, T and C.
    Both returned channels use the normalized intensity convention of the model.
    """
    return _restore(
        volume_zyx,
        model_archive,
        runtime_directory,
        (source_shape_zyx, origin_zyx, source_geometry),
        cancel_check,
    )


def _restore(volume_zyx, model_archive, runtime_directory, grid, cancel_check):
    with _native_lifetime() as check_supervisor:

        def check():
            check_supervisor()
            if cancel_check is not None and cancel_check():
                raise InterruptedError(
                    "CARE demonstration cancelled."
                    if grid is None
                    else "CARE restoration cancelled."
                )

        check()
        if grid is None:
            volume = spec.require_demo_volume(volume_zyx)
            normalized = spec.normalize_demo(volume)
            window = spec.NORMALIZATION_WINDOW
            sample = {
                "source": spec.DEMO_SOURCE,
                "publisher_tiff_sha256": spec.DEMO_TIFF_SHA256,
                "publisher_crop_zyx_half_open": [list(bounds) for bounds in spec.CROP_ZYX],
                "axes": "ZYX",
                "shape_zyx": list(spec.SHAPE_ZYX),
                "calibration": None,
                "scalar_channels": 1,
                "array_order": "Z section, Y row, X column",
                "resampled": False,
            }
        else:
            volume = spec.require_volume(volume_zyx)
            sample = spec.region_grid(volume.shape, *grid)
            normalized, window = spec.normalize_region(volume)
        archive = verified_archive(model_archive)
        try:

            def poll_runtime():
                check()
                return False

            python, site, base_sha = validate_runtime_with_identity(runtime_directory, poll_runtime)
        except InterruptedError:
            raise
        except (OSError, ValueError):
            raise ValueError("Choose the verified shared StarDist/CARE CPU environment.") from None
        try:
            with tempfile.TemporaryDirectory(prefix="loci-care-planaria-") as scratch:
                working = Path(scratch)
                check()
                _materialize_model(archive, working)
                normalized.astype("<f4", copy=False).tofile(working / "input.f32")
                check()
                _execute(python, site, working, check, volume.shape)
                data = _read_regular(working / "output.f32", math.prod(volume.shape) * 2 * 4)
                location, scale = _decode_output(data, volume.shape)
                check()
        except (TimeoutError, InterruptedError):
            raise
        except OSError:
            raise ValueError("CARE could not access its local model, runtime or output.") from None

    return CarePlanariaRestoration(
        location=location,
        scale=scale,
        receipt={
            "schema": "loci.care-planaria-demo/v1"
            if grid is None
            else "loci.care-planaria-region/v1",
            "model_id": spec.MODEL_ID,
            "model_source": spec.MODEL_SOURCE,
            "model_archive_sha256": spec.ARCHIVE_SHA256,
            "model_members_sha256": {
                name: digest for name, (_, digest) in spec.MODEL_FILES.items()
            },
            "model_terms": spec.MODEL_TERMS,
            "model_terms_source": spec.MODEL_TERMS_SOURCE,
            "publication_doi": spec.PUBLICATION_DOI,
            "runtime": {
                "python": RUNTIME_VERSIONS["python"],
                "tensorflow": RUNTIME_VERSIONS["tensorflow"],
                **runtime_windows.identity("stardist", base_sha, SITE_SHA256, PYTHON_SHA256),
                "base_libraries_sha256": base_sha,
                "device": "CPU",
                "tensorflow_intra_op_threads": 2,
                "tensorflow_inter_op_threads": 1,
                "onednn": False,
            },
            "sample": sample,
            "measured": {
                "dtype": "<u2",
                "unit": "as supplied detector values",
                "voxels_sha256": _array_hash(volume),
            },
            "preprocessing": {
                "method": "crop-global rounded Fiji percentile ranks; float32 lower clamp only",
                "percentiles": list(spec.NORMALIZATION_PERCENTILES),
                "window_detector_values": list(window),
                "normalized_zyx_sha256": _array_hash(normalized),
                "tiles": 1,
                "padding": "none added; native SavedModel boundary behavior",
            },
            "restoration": {
                "dtype": "<f4",
                "unit": "dimensionless normalized model intensity",
                "location_zyx_sha256": _array_hash(location),
                "scale_zyx_sha256": _array_hash(scale),
                "scale_semantics": "Laplace scale, not a calibrated uncertainty interval",
                **(
                    {
                        "scale_unit": "dimensionless normalized model intensity",
                        "boundary_context": "selected crop only; outside voxels excluded",
                    }
                    if grid is not None
                    else {}
                ),
                "output_bzyxc_sha256": hashlib.sha256(data).hexdigest(),
                "valid_for_measured_intensity": False,
            },
        },
    )
