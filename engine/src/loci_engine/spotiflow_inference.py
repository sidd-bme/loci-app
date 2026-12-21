"""Optional offline Spotiflow inference on a single, full native scalar YX plane."""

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
from dataclasses import dataclass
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


@dataclass(frozen=True)
class Checkpoint:
    name: str
    size: int
    sha256: str
    probability: float
    members: dict[str, tuple[int, str]]

    @property
    def model_id(self):
        return "spotiflow-" + self.name.replace("_", "-")

    @property
    def archive(self):
        return self.name + ".zip"

    @property
    def version(self):
        return f"{self.name} 0.6.0 best"

    def worker_spec(self):
        return self.identity() | {"prob_thresh": self.probability}

    def identity(self):
        return {
            "model_id": self.model_id,
            "model_version": self.version,
            "archive_sha256": self.sha256,
            "model_files_sha256": {name: digest for name, (_, digest) in self.members.items()},
        }


# The archive digest covers all upstream assets. Only these three model files
# enter the temporary worker directory. Never materialize last.pt or metadata.
FLUO_LIVE = Checkpoint("fluo_live", ARCHIVE_SIZE, ARCHIVE_SHA256, 0.5, MODEL_FILES)
GENERAL = Checkpoint(
    "general",
    87_885_382,
    "1da93a8282fedab697dbb9f5c24f623e452063b296ffaad9becd0afdc7bd2797",
    0.49999999999999994,
    {
        "best.pt": (47408604, "1c3575464d621924b27f4deb66495b807f175a0ccd995d3533403f00daf806f2"),
        "config.yaml": (389, "507b60fab22c08e8819da3f7c84d8a85b3fdce4caca14c18d101b502109b0649"),
        "thresholds.yaml": (76, "4c054d3cbb2825df7a4672a63ef454fbc25a7a01e53faefc431793068ac6367e"),
    },
)
HYBISS = Checkpoint(
    "hybiss",
    87_945_684,
    "d6221339a104cddfac77b3b8a1014bd316a7060934d69bc078f5a653cb72658b",
    0.5319999999999999,
    {
        "best.pt": (47408604, "fa5d5cb313bcfd75527f3d0962ccc3654bc7aa33359097d16f3b0835b0103bd1"),
        "config.yaml": (368, "10253c542bcc21348a1a5b3810de1950be7250be51147f96a8c679eef3cc583a"),
        "thresholds.yaml": (74, "62dee75197686a9ea85fe0bf493f8ec2bcefbea20ef2748948d437b627e44045"),
    },
)
SYNTH_COMPLEX = Checkpoint(
    "synth_complex",
    87_896_954,
    "e47cf86a4d0ec5defa7712d8ac33b988a843c66428e9e2a4333a5697d52c1c97",
    0.5239999999999999,
    {
        "best.pt": (47408604, "bdac7d769d8c4b3450e4782ed5a2f6a575892058ee36ad19ef656a610efeb3be"),
        "config.yaml": (368, "10253c542bcc21348a1a5b3810de1950be7250be51147f96a8c679eef3cc583a"),
        "thresholds.yaml": (74, "2f0e41aec62d34814c9d6929bd7b6087cbdb15a4c24e867ab8f7879167d7a4c6"),
    },
)
CHECKPOINTS = {m.model_id: m for m in (FLUO_LIVE, GENERAL, HYBISS, SYNTH_COMPLEX)}


def checkpoint(model_id):
    if not isinstance(model_id, str) or model_id not in CHECKPOINTS:
        raise ValueError("Unsupported Spotiflow model identity.")
    return CHECKPOINTS[model_id]


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _identity(base_sha256=BASE_SHA256, model=FLUO_LIVE):
    return {
        "schema": "loci.spotiflow-native/v1",
        **model.identity(),
        "model_source": MODEL_SOURCE,
        "model_license": "BSD-3-Clause",
        "runtime": dict(RUNTIME_VERSIONS),
        "runtime_platform": (
            runtime_windows.PLATFORM
            if base_sha256 == runtime_windows.archives.BASE_SHA256
            else "macOS-arm64"
        ),
        **runtime_windows.identity("spotiflow", base_sha256, SITE_SHA256, PYTHON_SHA256),
        "base_libraries_sha256": base_sha256,
    }


def _parameters(window, model=FLUO_LIVE):
    return {
        "axes": "YX",
        "normalization": "global float32 percentiles 1 and 99.8; epsilon 1e-20; unclipped",
        "percentile_window": window,
        "device": "cpu",
        "threads": 1,
        "n_tiles": [4, 4],
        "prob_thresh": model.probability,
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


def _archive(path, model):
    data = _read(path, model.size, exact=True)
    if _sha(data) != model.sha256:
        raise ValueError(f"Select the original {model.archive} from model release 0.6.0.")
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


def spotiflow_status(model_id=MODEL_ID):
    model = checkpoint(model_id)
    runtime_ready = model_ready = False
    platform_supported = supported()
    if platform_supported:
        with suppress(OSError, ValueError):
            runtime_ready = runtime_windows.present(_registered())
        with suppress(OSError, ValueError):
            _archive(_store() / model.archive, model)
            model_ready = True
    return {
        "model_id": model.model_id,
        "model_version": model.version,
        "platform_supported": platform_supported,
        "runtime_ready": runtime_ready,
        "model_ready": model_ready,
        "ready": platform_supported and runtime_ready and model_ready,
        "runtime": dict(RUNTIME_VERSIONS),
        "archive_sha256": model.sha256,
        "archive_bytes": model.size,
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


def install_spotiflow_model(archive_path, model_id=MODEL_ID):
    model = checkpoint(model_id)
    if not supported():
        raise ValueError("Spotiflow setup needs Apple silicon macOS or Windows x64.")
    if not Path(archive_path).is_absolute():
        raise ValueError(f"Select an absolute path to the original {model.archive}.")
    try:
        _publish(model.archive, _archive(Path(archive_path), model))
    except OSError:
        raise ValueError("Unable to install the local Spotiflow archive.") from None
    return spotiflow_status(model_id)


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
    model = checkpoint(receipt.get("model_id"))
    identity = _identity(receipt["base_libraries_sha256"], model)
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
        or canonical_json(params) != canonical_json(_parameters(window, model))
    ):
        raise ValueError("Invalid Spotiflow detector settings or normalization window.")


def _materialize(archive, work, model):
    folder = work / "model"
    folder.mkdir()
    with ZipFile(io.BytesIO(archive)) as z:
        for name, (size, digest) in model.members.items():
            key = model.name + "/" + name
            if z.namelist().count(key) != 1:
                raise ValueError("Missing or duplicate Spotiflow model member.")
            member = z.getinfo(key)
            if member.file_size != size:
                raise ValueError("Unexpected Spotiflow model member size.")
            data = z.read(member)
            if _sha(data) != digest:
                raise ValueError("Unexpected Spotiflow model member digest.")
            (folder / name).write_bytes(data)


def _execute(python, site, work, check, model):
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
        canonical_json(model.worker_spec()),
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


def _outputs(work, shape, check, model=FLUO_LIVE):
    full = _read(work / "points.raw", MAX_POINTS * 32)
    if len(full) % 32:
        raise ValueError("Truncated Spotiflow point data.")
    rows = np.frombuffer(full, dtype="<f8").reshape(-1, 4)
    if (
        not np.isfinite(rows).all()
        or (rows[:, :2] < 0).any()
        or (rows[:, :2] >= np.asarray(shape)).any()
        or ((rows[:, 3] < model.probability) | (rows[:, 3] > 1)).any()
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


def run_spotiflow(plane_yx, *, model_id=MODEL_ID, cancel_check=None):
    """Return official CLI CSV bytes and an independently bound, path-free receipt."""
    from .research_tissue_integration import _native_lifetime

    def check_cancel():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("Spotiflow inference cancelled.")

    check_cancel()
    model = checkpoint(model_id)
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
            archive = _archive(_store() / model.archive, model)
            check()
            with tempfile.TemporaryDirectory(prefix="loci-spotiflow-") as scratch:
                work = Path(scratch)
                _materialize(archive, work, model)
                del archive
                plane.tofile(work / "plane.raw")
                (work / "input.json").write_text(
                    canonical_json(
                        {
                            "shape": shape,
                            "dtype": plane.dtype.str,
                            "max_points": MAX_POINTS,
                            "model": model.worker_spec(),
                        }
                    )
                )
                check()
                _execute(python, site, work, check, model)
                csv, count, full_sha = _outputs(work, shape, check, model)
            check()
    except (InterruptedError, TimeoutError):
        raise
    except OSError:
        raise ValueError(
            "Could not access local Spotiflow model, runtime or scratch files."
        ) from None
    receipt = _identity(observed_base, model) | {
        "parameters": _parameters(window, model),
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
