"""Optional offline fluo_live inference on a single, full native scalar YX plane."""

import hashlib
import io
import json
import math
import os
import re
import subprocess
import tempfile
import time
from contextlib import suppress
from pathlib import Path
from zipfile import ZipFile

import numpy as np

from . import runtime_windows
from .cellpose_backend import _default_model_home
from .method_runtime import _stop_child
from .research_project import canonical_json
from .spotiflow import MAX_CSV_BYTES, MAX_POINTS, _rows
from .spotiflow_inference_runtime import (
    APPROVED_BASES,
    BASE_SHA256,
    PYTHON_SHA256,
    RUNTIME_VERSIONS,
    SITE_SHA256,
    supported,
    validate_runtime,
)
from .spotiflow_inference_worker import CPU_PROGRAM
from .tapenade_backend import _bounded_read

MODEL_ID = "spotiflow-fluo-live"
MODEL_VERSION = "fluo_live 0.6.0 best"
MODEL_SOURCE = "https://github.com/weigertlab/spotiflow-models/releases/tag/0.6.0"
ARCHIVE_SHA256 = "4d29f6874bc6ecbcacf760e2fb34d3547c0ec899ad449415fcbfd8637f32e729"
ARCHIVE_SIZE = 87866897
MODEL_FILES = {
    "best.pt": (47409422, "9ffe622630950c888514a173990cb76dad8a578946481b112d7a701ce5d16278"),
    "config.yaml": (416, "9c04e562ef8dc1ca4167d032506533051638ef15cbb55e3c5bb58e3baa2164e5"),
    "thresholds.yaml": (48, "2df985d6c7706b710f77a49217af9213a236595e0a07320decc01be3736eba94"),
}
MIN_SIDE = 64
MAX_SIDE = 1024
TIMEOUT_SECONDS = 300
CSV_HEADER = b"y,x,intensity,probability\n"


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _identity(base_sha256=BASE_SHA256):
    return {
        "schema": "loci.spotiflow-native/v1",
        "model_id": MODEL_ID,
        "model_version": MODEL_VERSION,
        "model_source": MODEL_SOURCE,
        "model_license": "BSD-3-Clause",
        "archive_sha256": ARCHIVE_SHA256,
        "model_files_sha256": {name: digest for name, (_, digest) in MODEL_FILES.items()},
        "runtime": dict(RUNTIME_VERSIONS),
        "runtime_platform": (
            runtime_windows.PLATFORM
            if base_sha256 == runtime_windows.archives.BASE_SHA256
            else "macOS-arm64"
        ),
        **runtime_windows.identity("spotiflow", base_sha256, SITE_SHA256, PYTHON_SHA256),
        "base_libraries_sha256": base_sha256,
    }


def _parameters(window):
    return {
        "axes": "YX",
        "normalization": "global float32 percentiles 1 and 99.8; epsilon 1e-20; unclipped",
        "percentile_window": window,
        "device": "cpu",
        "threads": 1,
        "n_tiles": [4, 4],
        "prob_thresh": 0.5,
        "min_distance": 1,
        "exclude_border": False,
        "peak_mode": "fast",
        "subpix_radius": 0,
        "scale": None,
        "fit_params": False,
        "columns": ["y", "x", "intensity", "probability"],
        "csv_decimals": [4, 4, 2, 3],
    }


def _read(path, limit, *, exact=False):
    try:
        return _bounded_read(path, limit, exact_size=exact)
    except (OSError, ValueError):
        raise ValueError("Missing or invalid local Spotiflow file.") from None


def _store(create=False):
    folder = _default_model_home() / "spotiflow-fluo-live-0.6.0"
    if os.name == "nt":
        return runtime_windows.store(folder, create)
    if create:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if folder.is_symlink():
        raise ValueError("Spotiflow requires a local model directory.")
    return folder


def _archive(path):
    data = _read(path, ARCHIVE_SIZE, exact=True)
    if _sha(data) != ARCHIVE_SHA256:
        raise ValueError("Select the original fluo_live.zip from model release 0.6.0.")
    return data


def _publish(name, data):
    folder = _store(create=True)
    if os.name == "nt":
        return runtime_windows.publish(folder, name, data)
    path = None
    try:
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
            path = Path(tmp.name)
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(path, folder / name)
    finally:
        if path is not None:
            path.unlink(missing_ok=True)


def _registered():
    record = json.loads(_read(_store() / "runtime.json", 8192))
    if (
        not isinstance(record, dict)
        or set(record) != {"directory", "runtime"}
        or record["runtime"] != runtime_windows.local_site("spotiflow", SITE_SHA256)
        or not isinstance(record["directory"], str)
        or not Path(record["directory"]).is_absolute()
    ):
        raise ValueError("Register the supported local Spotiflow runtime.")
    return Path(record["directory"])


def spotiflow_status():
    runtime_ready = model_ready = False
    platform_supported = supported()
    if platform_supported:
        with suppress(OSError, ValueError):
            runtime_ready = runtime_windows.present(_registered())
        with suppress(OSError, ValueError):
            _archive(_store() / "fluo_live.zip")
            model_ready = True
    return {
        "model_id": MODEL_ID,
        "model_version": MODEL_VERSION,
        "platform_supported": platform_supported,
        "runtime_ready": runtime_ready,
        "model_ready": model_ready,
        "ready": platform_supported and runtime_ready and model_ready,
        "runtime": dict(RUNTIME_VERSIONS),
        "archive_sha256": ARCHIVE_SHA256,
        "archive_bytes": ARCHIVE_SIZE,
        "min_shape_yx": [MIN_SIDE, MIN_SIDE],
        "max_shape_yx": [MAX_SIDE, MAX_SIDE],
    }


def register_spotiflow_runtime(env_dir):
    if not Path(env_dir).is_absolute():
        raise ValueError("Select an absolute Spotiflow runtime directory.")
    try:
        env = Path(env_dir) if os.name == "nt" else Path(env_dir).resolve(strict=True)
        validate_runtime(env)
        site = runtime_windows.local_site("spotiflow", SITE_SHA256)
        _publish("runtime.json", canonical_json({"directory": str(env), "runtime": site}).encode())
    except OSError:
        raise ValueError("Unable to register the local Spotiflow environment.") from None
    return spotiflow_status()


def install_spotiflow_model(archive_path):
    if not supported():
        raise ValueError("Spotiflow setup needs Apple silicon macOS or Windows x64.")
    if not Path(archive_path).is_absolute():
        raise ValueError("Select an absolute path to the original fluo_live.zip.")
    try:
        _publish("fluo_live.zip", _archive(Path(archive_path)))
    except OSError:
        raise ValueError("Unable to install the local Spotiflow archive.") from None
    return spotiflow_status()


def validate_spotiflow_grid(shape_yx, dtype):
    if (
        not isinstance(shape_yx, (list, tuple))
        or len(shape_yx) != 2
        or any(
            isinstance(n, bool)
            or not isinstance(n, (int, np.integer))
            or not MIN_SIDE <= n <= MAX_SIDE
            for n in shape_yx
        )
    ):
        raise ValueError("Spotiflow requires a native YX plane with 64–1024 pixels per side.")
    if np.dtype(dtype) not in (np.uint8, np.uint16, np.float32):
        raise ValueError("Spotiflow accepts native uint8, uint16 or float32 signal.")


def validate_receipt(receipt, *, shape_yx, point_count, output_sha256):
    """Verify a native run's pinned identities and its binding to the retained table."""
    if not isinstance(receipt, dict) or not runtime_windows.approved(
        "spotiflow", receipt.get("base_libraries_sha256"), APPROVED_BASES
    ):
        raise ValueError("Unexpected Spotiflow base runtime identity.")
    identity = _identity(receipt["base_libraries_sha256"])
    fields = {
        "parameters",
        "shape_yx",
        "input_dtype",
        "input_plane_sha256",
        "point_count",
        "output_sha256",
        "full_precision_sha256",
    }
    if not isinstance(receipt, dict) or set(receipt) != set(identity) | fields:
        raise ValueError("Invalid Spotiflow inference receipt.")
    if any(receipt[k] != v for k, v in identity.items()):
        raise ValueError("Spotiflow model or runtime identity changed.")
    if (
        type(receipt["point_count"]) is not int
        or not 0 <= receipt["point_count"] <= MAX_POINTS
        or receipt["point_count"] != point_count
        or receipt["output_sha256"] != output_sha256
        or receipt["shape_yx"] != list(shape_yx)
        or receipt["input_dtype"] not in ("|u1", "<u2", "<f4")
        or any(
            not isinstance(receipt[k], str) or not re.fullmatch(r"[0-9a-f]{64}", receipt[k])
            for k in ("input_plane_sha256", "full_precision_sha256", "output_sha256")
        )
    ):
        raise ValueError("Spotiflow point count, grid or content identity disagrees.")
    validate_spotiflow_grid(receipt["shape_yx"], receipt["input_dtype"])
    params = receipt["parameters"]
    window = params.get("percentile_window") if isinstance(params, dict) else None
    if (
        not isinstance(window, list)
        or len(window) != 2
        or not all(type(v) in (int, float) and math.isfinite(v) for v in window)
        or window[0] > window[1]
        or canonical_json(params) != canonical_json(_parameters(window))
    ):
        raise ValueError("Invalid Spotiflow detector settings or normalization window.")


def _materialize(archive, work):
    folder = work / "fluo_live"
    folder.mkdir()
    with ZipFile(io.BytesIO(archive)) as z:
        for name, (size, digest) in MODEL_FILES.items():
            member = z.getinfo("fluo_live/" + name)
            if member.file_size != size:
                raise ValueError("Unexpected fluo_live model member size.")
            data = z.read(member)
            if _sha(data) != digest:
                raise ValueError("Unexpected fluo_live model member digest.")
            (folder / name).write_bytes(data)


def _execute(python, site, work, check):
    env = {
        "HOME": str(work),
        "TMPDIR": str(work),
        "MPLCONFIGDIR": str(work / "mpl"),
        "LANG": "en_US.UTF-8",
        "PATH": "/usr/bin:/bin",
        "WANDB_MODE": "disabled",
        "TORCH_FORCE_WEIGHTS_ONLY_LOAD": "1",
        "OMP_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "VECLIB_MAXIMUM_THREADS": "1",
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
        str(os.getpid()),
    ]
    if os.name == "nt":
        return runtime_windows.execute(
            command, work, env, check, TIMEOUT_SECONDS, "Spotiflow", cpu_seconds=240
        )
    with subprocess.Popen(
        command,
        start_new_session=True,
        cwd=work,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as child:
        try:
            deadline = time.monotonic() + TIMEOUT_SECONDS
            while child.poll() is None:
                check()
                if time.monotonic() > deadline:
                    raise TimeoutError("Spotiflow exceeded its CPU inference time budget.")
                time.sleep(0.1)
            check()
            if child.returncode:
                raise ValueError("The verified Spotiflow worker could not complete inference.")
        except BaseException:
            _stop_child(child)
            raise


def _outputs(work, shape, check):
    full = _read(work / "points.raw", MAX_POINTS * 32)
    if len(full) % 32:
        raise ValueError("Truncated Spotiflow point data.")
    rows = np.frombuffer(full, dtype="<f8").reshape(-1, 4)
    if (
        not np.isfinite(rows).all()
        or (rows[:, :2] < 0).any()
        or (rows[:, :2] >= np.asarray(shape)).any()
        or ((rows[:, 3] < 0.5) | (rows[:, 3] > 1)).any()
    ):
        raise ValueError("Spotiflow returned invalid native point values.")
    csv = _read(work / "points.csv", MAX_CSV_BYTES)
    if not csv.startswith(CSV_HEADER):
        raise ValueError("Invalid Spotiflow CLI columns.")
    data = {"height": shape[0], "width": shape[1], "csv": csv.decode("ascii")}
    coordinates = np.round(rows[:, :2], 4)
    intensities = np.round(rows[:, 2].astype(np.float32), 2)
    probabilities = np.round(rows[:, 3], 3)
    for i, (point, yx, intensity, probability) in enumerate(
        zip(_rows(data), coordinates, intensities, probabilities, strict=True)
    ):
        if i % 1000 == 0:
            check()
        # Pandas prints the shortest decimal representation of the rounded
        # float32 intensity. Coordinates and peak probabilities are float64.
        if (
            (point["y"], point["x"]) != tuple(yx)
            or point["upstream_intensity"] != float(str(intensity))
            or point["detector_probability"] != probability
        ):
            raise ValueError("Spotiflow CSV rows disagree with full-precision detections.")
    return csv, len(rows), _sha(full)


def percentile_window(plane):
    if not np.isfinite(plane).all():
        raise ValueError("Spotiflow requires finite native intensities.")
    with np.errstate(over="ignore", invalid="ignore", divide="ignore"):
        # Calculate on float32, matching upstream's pre-normalization cast.
        lo, hi = np.percentile(plane.astype(np.float32, copy=False), [1, 99.8])
        span = np.float32(hi) - np.float32(lo)
        extents = np.array([plane.min(), plane.max()], dtype=np.float32) - np.float32(lo)
        if (
            not np.isfinite(span)
            or span < 0
            or not np.isfinite(extents / (span + np.float32(1e-20))).all()
        ):
            raise ValueError("Spotiflow requires finite normalized float32 signal.")
    return [float(lo), float(hi)]


def run_spotiflow(plane_yx, *, cancel_check=None):
    """Return official CLI CSV bytes and an independently bound, path-free receipt."""
    from .research_tissue_integration import _native_lifetime

    def check_cancel():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("Spotiflow inference cancelled.")

    check_cancel()
    if not isinstance(plane_yx, np.ndarray):
        raise TypeError("Spotiflow requires a native NumPy image plane.")
    validate_spotiflow_grid(plane_yx.shape, plane_yx.dtype)
    plane = np.array(plane_yx, order="C", copy=True)
    window = percentile_window(plane)
    shape = list(plane.shape)
    try:
        with _native_lifetime() as check_supervisor:

            def check():
                check_supervisor()
                check_cancel()

            check()
            python, site, observed_base = validate_runtime(_registered(), check)
            archive = _archive(_store() / "fluo_live.zip")
            check()
            with tempfile.TemporaryDirectory(prefix="loci-spotiflow-") as scratch:
                work = Path(scratch)
                _materialize(archive, work)
                del archive
                plane.tofile(work / "plane.raw")
                (work / "input.json").write_text(
                    canonical_json(
                        {"shape": shape, "dtype": plane.dtype.str, "max_points": MAX_POINTS}
                    )
                )
                check()
                _execute(python, site, work, check)
                csv, count, full_sha = _outputs(work, shape, check)
            check()
    except (InterruptedError, TimeoutError):
        raise
    except OSError:
        raise ValueError(
            "Could not access local Spotiflow model, runtime or scratch files."
        ) from None
    receipt = _identity(observed_base) | {
        "parameters": _parameters(window),
        "shape_yx": shape,
        "input_dtype": plane.dtype.str,
        "input_plane_sha256": _sha(memoryview(plane).cast("B")),
        "point_count": count,
        "full_precision_sha256": full_sha,
        "output_sha256": _sha(csv),
    }
    validate_receipt(
        receipt, shape_yx=shape, point_count=count, output_sha256=receipt["output_sha256"]
    )
    check_cancel()
    return csv, receipt
