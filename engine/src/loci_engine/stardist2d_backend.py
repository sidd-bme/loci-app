"""Explicitly provisioned CPU inference for StarDist 2D fluorescence nuclei models.

Reuses the exact verified optional CPython 3.12 / TensorFlow 2.16 /
StarDist 0.9.2 runtime shared with Tapenade StarDist3D while pinning the
selected upstream release archive and members.
"""

from __future__ import annotations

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
from dataclasses import dataclass
from functools import wraps
from pathlib import Path
from zipfile import ZipFile

import numpy as np

from . import runtime_windows
from .cellpose_backend import _default_model_home
from .stardist2d_worker import CPU_PROGRAM
from .tapenade_runtime import (
    PYTHON_SHA256,
    RUNTIME_VERSIONS,
    SITE_SHA256,
    supported,
    validate_runtime,
    validate_runtime_with_identity,
)

MODEL_ID = "stardist-2d-versatile-fluo"
MODEL_VERSION = "2D_versatile_fluo · stardist-models v0.1"
RELEASE = "https://github.com/stardist/stardist-models/releases/download/v0.1/"
MODEL_NAME = "python_2D_versatile_fluo.zip"
MODEL_SOURCE = RELEASE + MODEL_NAME
MODEL_LICENSE = "BSD-3-Clause"
ARCHIVE_SHA256 = "4ad678d0758eed6e55625f1b5ae30771e59adb79f1239e09b9772eac8846c3dd"
ARCHIVE_SIZE = 5_320_433
MODEL_FILES = {
    "weights_best.h5": (
        5_771_480,
        "42202bd269c8106782316f1a2c75afb3f5ffa65e525c2e155ee0ced3a95da349",
    ),
    "config.json": (
        1_021,
        "836da16282c3e0db1ba2e58f377e977419887ace8c737ebde16a094d58d50f74",
    ),
    "thresholds.json": (
        39,
        "5cd6aac6e923f8659b63a9e297485920d45a59dad35371ddb8b6ae4be398d805",
    ),
}
DEFAULT_PROB_THRESH = 0.479071463157368
DEFAULT_NMS_THRESH = 0.3
MIN_SHAPE_YX = (32, 32)
MAX_SHAPE_YX = (4096, 4096)
MAX_PIXELS = 4_194_304
TILE_THRESHOLD = 1024
RUNTIME_NAME = "runtime.json"
TIMEOUT_SECONDS = 300
_UNSET = object()


@dataclass(frozen=True)
class Checkpoint:
    model_id: str
    version: str
    archive_name: str
    size: int
    sha256: str
    weights: str
    members: dict[str, tuple[int, str]]
    prob: float
    nms: float

    def identity(self) -> dict[str, str]:
        return {
            "model_id": self.model_id,
            "model_version": self.version,
            "model_source": RELEASE + self.archive_name,
            "model_license": MODEL_LICENSE,
            "archive_sha256": self.sha256,
            "weights_sha256": self.members[self.weights][1],
        }


VERSATILE = Checkpoint(
    MODEL_ID,
    MODEL_VERSION,
    MODEL_NAME,
    ARCHIVE_SIZE,
    ARCHIVE_SHA256,
    "weights_best.h5",
    MODEL_FILES,
    DEFAULT_PROB_THRESH,
    DEFAULT_NMS_THRESH,
)
DSB2018 = Checkpoint(
    model_id="stardist-2d-paper-dsb2018",
    version="2D_paper_dsb2018 · stardist-models v0.1",
    archive_name="python_2D_paper_dsb2018.zip",
    size=5_231_396,
    sha256="4c11cf68512341d9e8ce3d1278c64ceb8ac400582739f85fcab079a2e82840d2",
    weights="weights_last.h5",
    members={
        "weights_last.h5": (
            5_717_448,
            "784816ab04540be9d5069bea3de1183e1843c1a4a91abbec0b373e31f037fd39",
        ),
        "config.json": (
            391,
            "03f973864d937d126447fa20ed9d1a0dded63e1da60f21ba8f99ca76c6f12eb7",
        ),
        "thresholds.json": (
            40,
            "6d91889ebbccc3e6cb6b04eac8ba1b803507df2cf75bac3700f76d152f566e68",
        ),
    },
    prob=0.4178193636640508,
    nms=0.5,
)


def checkpoint(model_id: str) -> Checkpoint:
    for model in (VERSATILE, DSB2018):
        if isinstance(model_id, str) and model.model_id == model_id:
            return model
    raise ValueError("Unsupported StarDist 2D model identity.")


def _check_cancel(callback):
    if callback is not None and callback():
        raise InterruptedError("StarDist 2D inference cancelled.")


def _path_free_io(operation):
    @wraps(operation)
    def guarded(*args, **kwargs):
        try:
            return operation(*args, **kwargs)
        except (InterruptedError, TimeoutError):
            raise
        except OSError:
            raise ValueError(
                "StarDist 2D could not access its local runtime, model or working files."
            ) from None

    return guarded


def _store(model: Checkpoint = VERSATILE, *, create: bool = False) -> Path:
    home = _default_model_home()
    store = home / model.model_id
    if os.name == "nt":
        return runtime_windows.store(store, create)
    if create:
        home.mkdir(parents=True, exist_ok=True)
        store.mkdir(mode=0o700, exist_ok=True)
    if store.is_symlink():
        raise ValueError("StarDist 2D requires a regular local model directory.")
    return store


def _tapenade_runtime_record() -> Path:
    store = _default_model_home() / "tapenade-zenodo-14748083"
    if store.is_symlink():
        raise ValueError("StarDist 2D requires a regular local runtime directory.")
    return store / RUNTIME_NAME


def _bounded_read(path: Path, limit: int, exact_size: bool = False) -> bytes:
    with os.fdopen(runtime_windows.open_read(path), "rb") as stream:
        info = os.fstat(stream.fileno())
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_size > limit
            or (exact_size and info.st_size != limit)
        ):
            raise ValueError("Unexpected StarDist 2D file size or type.")
        data = stream.read(limit + 1)
        if len(data) != info.st_size:
            raise ValueError("StarDist 2D file changed while reading.")
    return data


def _verify_archive_members(archive: bytes, model: Checkpoint = VERSATILE) -> dict[str, bytes]:
    extracted: dict[str, bytes] = {}
    with ZipFile(io.BytesIO(archive)) as bundle:
        if sorted(bundle.namelist()) != sorted(model.members):
            raise ValueError("Unexpected StarDist 2D archive contents.")
        for name, (size, digest) in model.members.items():
            member = bundle.getinfo(name)
            if member.file_size != size:
                raise ValueError("Unexpected StarDist 2D checkpoint component size.")
            data = bundle.read(member)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError("Unexpected StarDist 2D checkpoint component identity.")
            extracted[name] = data
    return extracted


def _model_bytes(path: Path, model: Checkpoint) -> bytes:
    data = _bounded_read(path, model.size, exact_size=True)
    if hashlib.sha256(data).hexdigest() != model.sha256:
        raise ValueError(f"Select the exact StarDist 2D v0.1 {model.archive_name} archive.")
    _verify_archive_members(data, model)
    return data


def _publish(name: str, data: bytes, model: Checkpoint = VERSATILE) -> None:
    root = _store(model, create=True)
    if os.name == "nt":
        return runtime_windows.publish(root, name, data)
    temporary: Path | None = None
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


def _read_runtime_record(record_path: Path) -> Path:
    record = json.loads(_bounded_read(record_path, 8192))
    if not isinstance(record, dict) or record.get("runtime") != runtime_windows.local_site(
        "stardist", SITE_SHA256
    ):
        raise ValueError("Register the supported StarDist CPU environment.")
    path = record.get("directory")
    if not isinstance(path, str) or not Path(path).is_absolute():
        raise ValueError("Invalid StarDist runtime registration.")
    return Path(path)


def _registered() -> tuple[Path, str]:
    """Resolve the verified StarDist CPU runtime, reusing Tapenade's registration when present."""
    for origin, candidate in (
        ("stardist2d", _store() / RUNTIME_NAME),
        ("tapenade-shared", _tapenade_runtime_record()),
    ):
        try:
            env = _read_runtime_record(candidate)
        except (OSError, ValueError):
            continue
        if runtime_windows.present(env):
            return env, origin
    raise ValueError("Register the supported StarDist CPU environment.")


def stardist2d_status(model_id: str = MODEL_ID) -> dict[str, object]:
    model = checkpoint(model_id)
    runtime_ready = model_ready = False
    runtime_shared = False
    with suppress(OSError, ValueError):
        env, origin = _registered()
        runtime_ready = runtime_windows.present(env)
        runtime_shared = origin == "tapenade-shared"
    try:
        _model_bytes(_store(model) / model.archive_name, model)
        model_ready = True
    except (OSError, ValueError):
        pass
    return {
        "model_id": model.model_id,
        "model_version": model.version,
        "platform_supported": supported(),
        "runtime_ready": runtime_ready,
        "runtime_shared": runtime_shared,
        "model_ready": model_ready,
        "ready": runtime_ready and model_ready,
        "runtime": dict(RUNTIME_VERSIONS),
        "archive_name": model.archive_name,
        "archive_size_bytes": model.size,
        "archive_sha256": model.sha256,
        "default_prob_thresh": model.prob,
        "default_nms_thresh": model.nms,
        "min_shape_yx": list(MIN_SHAPE_YX),
        "max_shape_yx": list(MAX_SHAPE_YX),
        "max_pixels": MAX_PIXELS,
    }


@_path_free_io
def register_stardist2d_runtime(env_dir: str | Path) -> dict[str, object]:
    """Privileged, explicit selection of an already installed, locked StarDist CPU environment."""
    try:
        env = Path(env_dir) if os.name == "nt" else Path(env_dir).resolve(strict=True)
        validate_runtime(env)
    except OSError:
        raise ValueError(
            "Select the verified StarDist CPython 3.12 environment directory."
        ) from None
    _publish(
        RUNTIME_NAME,
        json.dumps(
            {"runtime": runtime_windows.local_site("stardist", SITE_SHA256), "directory": str(env)}
        ).encode(),
    )
    return stardist2d_status()


@_path_free_io
def install_stardist2d_model(
    archive_path: str | Path, model_id: str = MODEL_ID
) -> dict[str, object]:
    model = checkpoint(model_id)
    try:
        data = _model_bytes(Path(archive_path), model)
    except OSError:
        raise ValueError(
            f"Select the released {model.archive_name} archive from a regular local file."
        ) from None
    _publish(model.archive_name, data, model)
    return stardist2d_status(model_id)


def validate_stardist2d_grid(shape_yx, dtype) -> None:
    if len(shape_yx) != 2 or any(
        isinstance(v, bool) or not isinstance(v, (int, np.integer)) for v in shape_yx
    ):
        raise ValueError("StarDist 2D requires a two-dimensional native YX plane.")
    if (
        any(
            n < low or n > high
            for n, low, high in zip(shape_yx, MIN_SHAPE_YX, MAX_SHAPE_YX, strict=True)
        )
        or math.prod(map(int, shape_yx)) > MAX_PIXELS
    ):
        raise ValueError("Choose a native YX region within the StarDist 2D pixel budget.")
    if np.dtype(dtype) not in (np.uint8, np.uint16, np.float32):
        raise ValueError("StarDist 2D accepts native uint8, uint16 or float32 signal.")


def validate_stardist2d_thresholds(prob_thresh, nms_thresh) -> tuple[float, float]:
    values = []
    for name, value in (("prob_thresh", prob_thresh), ("nms_thresh", nms_thresh)):
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
            or not (0.0 < float(value) < 1.0)
        ):
            raise ValueError(f"StarDist 2D {name} must be a finite value strictly between 0 and 1.")
        values.append(float(value))
    return values[0], values[1]


def compute_tiles_yx(shape_yx: tuple[int, int] | list[int]) -> list[int]:
    h, w = int(shape_yx[0]), int(shape_yx[1])
    if h <= TILE_THRESHOLD and w <= TILE_THRESHOLD:
        return [1, 1]
    return [max(1, math.ceil(h / TILE_THRESHOLD)), max(1, math.ceil(w / TILE_THRESHOLD))]


def _materialize_model(archive: bytes, work: Path, model: Checkpoint) -> None:
    folder = work / "stardist_2d"
    folder.mkdir()
    for name, data in _verify_archive_members(archive, model).items():
        (folder / name).write_bytes(data)


def _execute(python: Path, site: Path, work: Path, cancel_check) -> None:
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
            command, work, env, cancel_check, TIMEOUT_SECONDS, "StarDist"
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
                _check_cancel(cancel_check)
                if time.monotonic() >= deadline:
                    raise TimeoutError("StarDist 2D CPU inference exceeded its time budget.")
                time.sleep(0.1)
            _check_cancel(cancel_check)
            if process.returncode:
                raise ValueError(
                    "The verified StarDist 2D CPU worker could not complete inference."
                )
        except BaseException:
            from .method_runtime import _stop_child

            _stop_child(process)
            raise


@_path_free_io
def run_stardist2d(
    plane_yx: np.ndarray,
    *,
    model_id: str = MODEL_ID,
    prob_thresh=_UNSET,
    nms_thresh=_UNSET,
    cancel_check=None,
) -> tuple[np.ndarray, dict[str, object]]:
    """Return native uint32 instance IDs and path-free execution provenance."""
    _check_cancel(cancel_check)
    if not isinstance(plane_yx, np.ndarray):
        raise TypeError("StarDist 2D requires a native NumPy signal plane.")
    validate_stardist2d_grid(plane_yx.shape, plane_yx.dtype)
    model = checkpoint(model_id)
    prob, nms = validate_stardist2d_thresholds(
        model.prob if prob_thresh is _UNSET else prob_thresh,
        model.nms if nms_thresh is _UNSET else nms_thresh,
    )
    if not np.isfinite(plane_yx).all():
        raise ValueError("StarDist 2D requires finite source values.")
    plane = np.array(plane_yx, order="C", copy=True)
    low, high = map(float, np.percentile(plane.astype(np.float64, copy=False), [1, 99.8]))
    if not 0 < high - low <= float(np.finfo(np.float32).max):
        raise ValueError(
            "The first and 99.8th percentiles must span a finite float32 intensity window."
        )
    try:
        env, _ = _registered()
        python, site, base_sha256 = validate_runtime_with_identity(env, cancel_check)
        archive = _model_bytes(_store(model) / model.archive_name, model)
    except InterruptedError:
        raise
    except OSError:
        raise ValueError(
            "Register the supported StarDist CPU environment and exact model archive."
        ) from None
    _check_cancel(cancel_check)
    shape = list(plane.shape)
    tiles = compute_tiles_yx(shape)
    from .research_tissue_integration import _native_lifetime

    with (
        _native_lifetime() as check_supervisor,
        tempfile.TemporaryDirectory(prefix="loci-stardist2d-") as directory,
    ):

        def interrupted():
            check_supervisor()
            _check_cancel(cancel_check)

        interrupted()
        work = Path(directory)
        _materialize_model(archive, work, model)
        plane.tofile(work / "plane.raw")
        (work / "input.json").write_text(
            json.dumps(
                {
                    "shape": shape,
                    "dtype": plane.dtype.str,
                    "tiles": tiles,
                    "prob_thresh": prob,
                    "nms_thresh": nms,
                }
            )
        )
        interrupted()
        _execute(python, site, work, interrupted)
        interrupted()
        data = _bounded_read(work / "labels.raw", plane.size * 4, exact_size=True)
        labels = np.frombuffer(data, dtype="<u4").reshape(plane.shape)
        window = json.loads(_bounded_read(work / "normalization.json", 256))
        if window != [low, high]:
            raise ValueError(
                "The StarDist 2D runtime returned an inconsistent normalization window."
            )
        interrupted()
    _check_cancel(cancel_check)
    return labels, {
        **model.identity(),
        "runtime": dict(RUNTIME_VERSIONS),
        **runtime_windows.identity("stardist", base_sha256, SITE_SHA256, PYTHON_SHA256),
        "base_libraries_sha256": base_sha256,
        "parameters": {
            "axes": "YX",
            "normalization": "global 1st and 99.8th percentiles, linear float32, unclipped",
            "percentile_window": window,
            "n_tiles": tiles,
            "prob_thresh": prob,
            "nms_thresh": nms,
            "seed": 0,
            "device": "CPU",
        },
        "shape_yx": shape,
        "input_dtype": plane.dtype.str,
        "input_pixel_sha256": hashlib.sha256(memoryview(plane).cast("B")).hexdigest(),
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
        status = register_stardist2d_runtime(args.env_dir)
    elif args.mode == "install-model":
        status = install_stardist2d_model(args.archive)
    else:
        status = stardist2d_status()
    print(json.dumps(status))


if __name__ == "__main__":
    main()
