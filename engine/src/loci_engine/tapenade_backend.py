"""Explicitly provisioned CPU inference on the native Tapenade StarDist3D grid."""

import hashlib
import io
import json
import math
import os
import stat
import subprocess
import tempfile
import time
from contextlib import suppress
from functools import wraps
from pathlib import Path
from zipfile import ZipFile

import numpy as np

from . import runtime_windows
from .cellpose_backend import _default_model_home
from .tapenade_runtime import BASE_SHA256 as BASE_SHA256
from .tapenade_runtime import (
    PYTHON_SHA256,
    RUNTIME_VERSIONS,
    SITE_SHA256,
    check_cancel,
    supported,
    validate_runtime,
    validate_runtime_with_identity,
)
from .tapenade_worker import CPU_PROGRAM

MODEL_ID = "stardist-tapenade-3d"
ARCHIVE_SHA256 = "c1b109a685254396838640b0f1dc48a8f5fda9a5a053ff17b23dac8703888ac8"
ARCHIVE_SIZE = 12628555
MODEL_FILES = {
    "weights_best.h5": (
        4741352,
        "f5e2baa8f771e1fc2bc49f7c599b598d0ae694f8e2f03197bf4c12c8bb4bdf50",
    ),
    "config.json": (1200, "d59d103b6341d8fa604ecfba7d0ae864548d32b5bb1638f43fc9c2d951be4d4e"),
    "thresholds.json": (55, "1de4d7fbca063d9a2011df4725e8c43e01be2865f3d3b1933da67063f62dc913"),
}
MAX_VOXELS = 6_500_000
MAX_SHAPE_ZYX = (64, 512, 512)
MIN_SHAPE_ZYX = (16, 32, 32)
MODEL_NAME = "stardist_tapenade_model.zip"
RUNTIME_NAME = "runtime.json"
TIMEOUT_SECONDS = 600


def _path_free_io(operation):
    @wraps(operation)
    def guarded(*args, **kwargs):
        try:
            return operation(*args, **kwargs)
        except (InterruptedError, TimeoutError):
            raise
        except OSError:
            raise ValueError(
                "Tapenade could not access its local runtime, model or working files."
            ) from None

    return guarded


def _store(create=False):
    home = _default_model_home()
    store = home / "tapenade-zenodo-14748083"
    if os.name == "nt":
        return runtime_windows.store(store, create)
    if create:
        home.mkdir(parents=True, exist_ok=True)
        store.mkdir(mode=0o700, exist_ok=True)
    if store.is_symlink():
        raise ValueError("Tapenade requires a regular local model directory.")
    return store


def _bounded_read(path, limit, exact_size=False):
    with os.fdopen(runtime_windows.open_read(path), "rb") as stream:
        info = os.fstat(stream.fileno())
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_size > limit
            or (exact_size and info.st_size != limit)
        ):
            raise ValueError("Unexpected Tapenade file size or type.")
        data = stream.read(limit + 1)
        if len(data) != info.st_size:
            raise ValueError("Tapenade file changed while reading.")
    return data


def _model_bytes(path):
    data = _bounded_read(path, ARCHIVE_SIZE, exact_size=True)
    if hashlib.sha256(data).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Select the exact Tapenade model archive from Zenodo 14748083.")
    return data


def _publish(name, data):
    root = _store(create=True)
    if os.name == "nt":
        return runtime_windows.publish(root, name, data)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, root / name)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _registered():
    record = json.loads(_bounded_read(_store() / RUNTIME_NAME, 8192))
    if not isinstance(record, dict) or record.get("runtime") != runtime_windows.local_site(
        "stardist", SITE_SHA256
    ):
        raise ValueError("Register the supported Tapenade CPU environment.")
    path = record.get("directory")
    if not isinstance(path, str) or not Path(path).is_absolute():
        raise ValueError("Invalid Tapenade runtime registration.")
    return Path(path)


def tapenade_status():
    runtime_ready = model_ready = False
    platform_supported = supported()
    if platform_supported:
        with suppress(OSError, ValueError):
            runtime_ready = runtime_windows.present(_registered())
        with suppress(OSError, ValueError):
            _model_bytes(_store() / MODEL_NAME)
            model_ready = True
    return {
        "model_id": MODEL_ID,
        "model_version": "Zenodo 14748083",
        "platform_supported": platform_supported,
        "runtime_ready": runtime_ready,
        "model_ready": model_ready,
        "ready": runtime_ready and model_ready,
        "runtime": dict(RUNTIME_VERSIONS),
        "archive_sha256": ARCHIVE_SHA256,
        "min_shape_zyx": list(MIN_SHAPE_ZYX),
        "max_shape_zyx": list(MAX_SHAPE_ZYX),
        "max_voxels": MAX_VOXELS,
        "spacing_um_zyx": [0.7] * 3,
    }


@_path_free_io
def register_tapenade_runtime(env_dir):
    """Privileged, explicit selection of an already installed, locked environment."""
    try:
        env = Path(env_dir) if os.name == "nt" else Path(env_dir).resolve(strict=True)
        validate_runtime(env)
    except OSError:
        raise ValueError(
            "Select the verified Tapenade CPython 3.12 environment directory."
        ) from None
    _publish(
        RUNTIME_NAME,
        json.dumps(
            {"runtime": runtime_windows.local_site("stardist", SITE_SHA256), "directory": str(env)}
        ).encode(),
    )
    return tapenade_status()


@_path_free_io
def install_tapenade_model(archive_path):
    try:
        data = _model_bytes(Path(archive_path))
    except OSError:
        raise ValueError(
            "Select the released Tapenade model ZIP from a regular local file."
        ) from None
    _publish(MODEL_NAME, data)
    return tapenade_status()


def validate_tapenade_grid(shape_zyx, spacing_um_zyx, dtype):
    if len(shape_zyx) != 3 or any(
        isinstance(v, bool) or not isinstance(v, (int, np.integer)) for v in shape_zyx
    ):
        raise ValueError("Tapenade requires a three-dimensional native ZYX volume.")
    if (
        any(
            n < low or n > high
            for n, low, high in zip(shape_zyx, MIN_SHAPE_ZYX, MAX_SHAPE_ZYX, strict=True)
        )
        or math.prod(map(int, shape_zyx)) > MAX_VOXELS
    ):
        raise ValueError("Choose a native ZYX region within the Tapenade volume budget.")
    if len(spacing_um_zyx) != 3 or not all(
        isinstance(v, (float, int, np.floating, np.integer))
        and math.isclose(v, 0.7, abs_tol=1e-6, rel_tol=0)
        for v in spacing_um_zyx
    ):
        raise ValueError("Tapenade requires calibrated 0.7 µm isotropic native voxels.")
    if np.dtype(dtype) not in (np.uint8, np.uint16, np.float32):
        raise ValueError("Tapenade accepts native uint8, uint16 or float32 signal.")


def _materialize_model(archive, work):
    folder = work / "tapenade_stardist"
    folder.mkdir()
    with ZipFile(io.BytesIO(archive)) as bundle:
        for name, (size, digest) in MODEL_FILES.items():
            member = bundle.getinfo("stardist_tapenade_model/tapenade_stardist/" + name)
            if member.file_size != size:
                raise ValueError("Unexpected Tapenade checkpoint component size.")
            data = bundle.read(member)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError("Unexpected Tapenade checkpoint component identity.")
            (folder / name).write_bytes(data)


def _execute(python, site, work, cancel_check):
    env = {
        "HOME": str(work),
        "TMPDIR": str(work),
        "MPLCONFIGDIR": str(work / "mpl"),
        "KERAS_HOME": str(work / "keras"),
        "LANG": "en_US.UTF-8",
        "PATH": "/usr/bin:/bin",
        "CUDA_VISIBLE_DEVICES": "-1",
        "TF_CPP_MIN_LOG_LEVEL": "3",
        "TF_NUM_INTRAOP_THREADS": "1",
        "TF_NUM_INTEROP_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "VECLIB_MAXIMUM_THREADS": "1",
        "NUMBA_CACHE_DIR": str(work / "numba"),
    }
    command = [
        str(python),
        "-I",
        "-B",
        "-S",
        "-X",
        f"pycache_prefix={work / 'pycache'}",
        "-c",
        CPU_PROGRAM,
        str(site),
        str(work),
    ]
    if os.name == "nt":
        return runtime_windows.execute(
            command, work, env, cancel_check, TIMEOUT_SECONDS, "Tapenade"
        )
    with subprocess.Popen(
        command,
        start_new_session=True,
        cwd=work,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as process:
        try:
            deadline = time.monotonic() + TIMEOUT_SECONDS
            while process.poll() is None:
                check_cancel(cancel_check)
                if time.monotonic() >= deadline:
                    raise TimeoutError("Tapenade CPU inference exceeded its time budget.")
                time.sleep(0.1)
            check_cancel(cancel_check)
            if process.returncode:
                raise ValueError("The verified Tapenade CPU worker could not complete inference.")
        except BaseException:
            # This child owns its session. Stop the entire group even if the
            # group leader exited first, then reap it before deleting the raw input.
            from .method_runtime import _stop_child

            _stop_child(process)
            raise


@_path_free_io
def run_tapenade(volume_zyx, spacing_um_zyx, *, cancel_check=None):
    """Return native uint32 instance IDs and path-free execution provenance."""
    check_cancel(cancel_check)
    if not isinstance(volume_zyx, np.ndarray):
        raise TypeError("Tapenade requires a native NumPy signal volume.")
    validate_tapenade_grid(volume_zyx.shape, spacing_um_zyx, volume_zyx.dtype)
    if not np.isfinite(volume_zyx).all():
        raise ValueError("Tapenade requires finite source values.")
    # Hold a read-only snapshot for hashing and child consumption.
    volume = np.array(volume_zyx, order="C", copy=True)
    low, high = map(float, np.percentile(volume.astype(np.float64, copy=False), [1, 99.8]))
    if not 0 < high - low <= float(np.finfo(np.float32).max):
        raise ValueError(
            "The first and 99.8th percentiles must span a finite float32 intensity window."
        )
    try:
        python, site, observed_base = validate_runtime_with_identity(_registered(), cancel_check)
        archive = _model_bytes(_store() / MODEL_NAME)
    except InterruptedError:
        raise
    except OSError:
        raise ValueError(
            "Register the supported Tapenade environment and exact model archive."
        ) from None
    check_cancel(cancel_check)
    shape = list(volume.shape)
    tiles = [1, *[max(1, min(4, int(n) // 64)) for n in shape[1:]]]
    from .research_tissue_integration import _native_lifetime

    # Native JSON dispatch runs on the main thread. Keep the supervisor guard
    # active through every write and the removal of the private scratch tree.
    with (
        _native_lifetime() as check_supervisor,
        tempfile.TemporaryDirectory(prefix="loci-tapenade-") as directory,
    ):

        def interrupted():
            check_supervisor()
            check_cancel(cancel_check)

        interrupted()
        work = Path(directory)
        _materialize_model(archive, work)
        volume.tofile(work / "volume.raw")
        (work / "input.json").write_text(
            json.dumps({"shape": shape, "dtype": volume.dtype.str, "tiles": tiles})
        )
        interrupted()
        _execute(python, site, work, interrupted)
        interrupted()
        data = _bounded_read(work / "labels.raw", volume.size * 4, exact_size=True)
        labels = np.frombuffer(data, dtype="<u4").reshape(volume.shape)
        window = json.loads(_bounded_read(work / "normalization.json", 256))
        if window != [low, high]:
            raise ValueError("The Tapenade runtime returned an inconsistent normalization window.")
        interrupted()
    check_cancel(cancel_check)
    return labels, {
        "model_id": MODEL_ID,
        "model_version": "Zenodo 14748083",
        "model_source": "https://doi.org/10.5281/zenodo.14748083",
        "model_license": "CC-BY-4.0",
        "archive_sha256": ARCHIVE_SHA256,
        "weights_sha256": MODEL_FILES["weights_best.h5"][1],
        "runtime": dict(RUNTIME_VERSIONS),
        **runtime_windows.identity("stardist", observed_base, SITE_SHA256, PYTHON_SHA256),
        "base_libraries_sha256": observed_base,
        "parameters": {
            "axes": "ZYX",
            "spacing_um_zyx": list(map(float, spacing_um_zyx)),
            "normalization": "global 1st and 99.8th percentiles, linear float32, clipped [0,1]",
            "percentile_window": window,
            "n_tiles": tiles,
            "prob_thresh": 0.465262536359377,
            "nms_thresh": 0.30000000000000004,
            "seed": 0,
            "device": "CPU",
        },
        "shape_zyx": shape,
        "input_dtype": volume.dtype.str,
        "input_voxel_sha256": hashlib.sha256(memoryview(volume).cast("B")).hexdigest(),
        "output_dtype": "uint32",
        "output_sha256": hashlib.sha256(data).hexdigest(),
    }


def main():
    import argparse

    p = argparse.ArgumentParser(description=__doc__)
    modes = p.add_subparsers(dest="mode", required=True)
    modes.add_parser("status")
    modes.add_parser("register-runtime").add_argument("env_dir")
    modes.add_parser("install-model").add_argument("archive")
    args = p.parse_args()
    if args.mode == "register-runtime":
        status = register_tapenade_runtime(args.env_dir)
    elif args.mode == "install-model":
        status = install_tapenade_model(args.archive)
    else:
        status = tapenade_status()
    print(json.dumps(status))


if __name__ == "__main__":
    main()
