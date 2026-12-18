"""Explicit, local Windows NVIDIA setup and a separate verified GPU process."""

from __future__ import annotations

import ctypes
import hashlib
import json
import os
import re
import sys
import tempfile
from contextlib import contextmanager, suppress
from pathlib import Path

from . import runtime_windows
from .cellpose_backend import MODEL_HOME_ENV, _default_model_home
from .cuda_payload import sources

MODEL_ID = "windows-cuda-13"
SITE_SHA256 = runtime_windows.SITE_DIGESTS["cuda"]
PROFILE = runtime_windows.PROFILES["cuda"]

# Isolated Python has neither a working-directory entry nor third-party site
# initialization. Check our embedded archive again before importing from it.
_BOOT = """import sys,hashlib
site,archive,expected,mode=sys.argv[1:5]
with open(archive,"rb") as f:
    if hashlib.file_digest(f,"sha256").hexdigest()!=expected:
        raise ValueError("The Loci GPU program changed")
def offline(event,args):
    if event in ("socket.connect","socket.getaddrinfo"):
        raise PermissionError("The local GPU worker runs offline")
sys.addaudithook(offline)
sys.path.extend([archive,site])
from loci_engine.cuda_worker import run
raise SystemExit(run(mode,sys.argv[5:]))
"""


def _driver():
    """Check the default device through Windows' system driver, without loading Torch."""
    if not runtime_windows.supported():
        return False
    try:
        driver = ctypes.WinDLL("nvcuda.dll", winmode=0x800)  # LOAD_LIBRARY_SEARCH_SYSTEM32
        version, device, major, minor = (ctypes.c_int() for _ in range(4))
        return (
            driver.cuInit(0) == 0
            and driver.cuDriverGetVersion(ctypes.byref(version)) == 0
            and version.value >= 13000
            and driver.cuDeviceGet(ctypes.byref(device), 0) == 0
            and driver.cuDeviceComputeCapability(ctypes.byref(major), ctypes.byref(minor), device)
            == 0
            and (major.value, minor.value) >= (7, 5)
        )
    except (OSError, AttributeError):
        return False


def supported():
    return runtime_windows.supported() and _driver()


def _store(create=False):
    return runtime_windows.store(_default_model_home() / "cuda-provision-v1", create)


def _registered():
    root = _store()
    with os.fdopen(runtime_windows.open_read(root / "runtime.json"), "rb") as stream:
        if os.fstat(stream.fileno()).st_size > 8192:
            raise ValueError("Unexpected NVIDIA setup record")
        record = json.loads(stream.read(8193))
    if (
        type(record) is not dict
        or set(record) != {"runtime", "directory"}
        or record["runtime"] != SITE_SHA256
        or type(record["directory"]) is not str
    ):
        raise ValueError("Check the installed NVIDIA runtime")
    env = Path(record["directory"])
    if (
        not env.is_absolute()
        or env.name != "env"
        or env.parent.parent != root
        or not re.fullmatch(r"build-[a-z0-9_]{8}", env.parent.name)
    ):
        raise ValueError("Select the managed NVIDIA runtime")
    return env


def _publish(name, data):
    runtime_windows.publish(_store(create=True), name, data)


def available():
    # For ordinary CPU users, avoid waking the discrete GPU to check an
    # accelerator they have never opted into.
    if runtime_windows.supported():
        with suppress(OSError, ValueError):
            return runtime_windows.present(_registered()) and _driver()
    return False


def status():
    driver = supported()
    ready = False
    if driver:
        with suppress(OSError, ValueError):
            ready = runtime_windows.present(_registered())
    return {
        "model_id": MODEL_ID,
        "platform_supported": runtime_windows.supported(),
        "driver_supported": driver,
        "runtime_ready": ready,
        "site_sha256": SITE_SHA256,
    }


def installer():
    from .runtime_provision import RuntimeInstaller

    return RuntimeInstaller(
        name="cuda",
        backend=sys.modules[__name__],
        status=status,
        lock_sha256=PROFILE.lock_sha256,
        wheel_count=PROFILE.wheel_count,
        total_bytes=PROFILE.total_bytes,
        required_free_bytes=PROFILE.required_free_bytes,
    )


def validate_runtime(directory, check=None):
    return runtime_windows.validate("cuda", directory, check)


@contextmanager
def worker(mode, check=None):
    """Pin interpreter and program throughout the supervised child lifetime."""
    if mode not in ("training", "cellpose") or not supported():
        raise ValueError("CUDA requires a compatible NVIDIA adapter and driver on Windows x64.")
    try:
        directory = _registered()
        if check:
            check()
        python, site, _ = validate_runtime(directory, check)
    except InterruptedError:
        raise
    except (OSError, ValueError):
        raise ValueError(
            "Install or repair the NVIDIA runtime in Loci before using CUDA."
        ) from None

    from . import windows_files as files

    data = sources()
    digest = hashlib.sha256(data).hexdigest()
    with (
        files.managed_directory(directory) as install,
        files.directory(python.parent) as interpreter,
        os.fdopen(files.open_regular(interpreter.fd, python.name), "rb") as executable,
        tempfile.TemporaryDirectory(prefix="loci-gpu-") as temp,
        files.managed_directory(Path(temp)) as scratch,
    ):
        if (
            hashlib.file_digest(executable, "sha256").hexdigest()
            != runtime_windows.archives.PYTHON_SHA256
        ):
            raise ValueError("The NVIDIA worker interpreter changed.")
        work = Path(temp)
        archive = work / "loci.zip"
        with (
            files.staged_file(
                scratch.fd, archive.name, expected=(len(data), digest), check=scratch.verify
            ) as fd,
            os.fdopen(fd, "wb", closefd=False) as stream,
        ):
            stream.write(data)
        env = {
            **runtime_windows._environment(work),
            "CUBLAS_WORKSPACE_CONFIG": ":4096:8",
            "CUDA_CACHE_DISABLE": "1",
            "ORT_DISABLE_TELEMETRY": "1",
            "HF_HUB_OFFLINE": "1",
            "OMP_NUM_THREADS": "1",
            "OPENBLAS_NUM_THREADS": "1",
            "CELLPOSE_LOCAL_MODELS_PATH": str(work),
            "TORCH_HOME": str(work),
            MODEL_HOME_ENV: str(_default_model_home()),
        }
        prefix = [
            str(python),
            "-I",
            "-B",
            "-S",
            "-X",
            "utf8",
            "-c",
            _BOOT,
            str(site),
            str(archive),
            digest,
            mode,
        ]
        with os.fdopen(files.open_regular(scratch.fd, archive.name), "rb"):
            install.verify()
            interpreter.verify()
            scratch.verify()
            yield prefix, env, work
            scratch.verify()
            interpreter.verify()
            install.verify()


def _receipt(data, required, size):
    from .cuda_worker import CUDA_VERSION, TORCH_VERSION

    counts = {
        "cudnn",
        "cuda_tiles",
        "available_bytes",
        "total_bytes",
        "peak_allocated_bytes",
        "peak_reserved_bytes",
    }
    if (
        type(data) is not dict
        or set(data) != counts | {"torch", "cuda", "python", "device", "capability"}
        or data["torch"] != TORCH_VERSION
        or data["cuda"] != CUDA_VERSION
        or data["python"] != "3.12.13"
        or type(data["device"]) is not str
        or not re.fullmatch(r"[A-Za-z0-9 +_.()-]{1,128}", data["device"])
        or type(data["capability"]) is not list
        or len(data["capability"]) != 2
        or any(type(x) is not int or not 0 <= x < 100 for x in data["capability"])
        or data["capability"] < [7, 5]
        or any(type(data[k]) is not int or not 0 < data[k] < 2**53 for k in counts)
        or not required <= data["available_bytes"] <= data["total_bytes"]
        or not data["peak_allocated_bytes"] <= data["peak_reserved_bytes"] <= data["total_bytes"]
        or data["cuda_tiles"] > 8 * size
    ):
        raise ValueError("CUDA execution could not be verified.")
    memory = {
        "required_bytes": required,
        "reservation": False,
        "observations": [
            {
                "device": "cuda",
                "available": True,
                "basis": "cuda-mem-get-info",
                "available_bytes": data["available_bytes"],
                "total_bytes": data["total_bytes"],
            }
        ],
    }
    return memory, {
        **data,
        "precision": "float32",
        "wheel_lock_sha256": PROFILE.lock_sha256,
        "runtime_files_sha256": SITE_SHA256,
        "python_sha256": runtime_windows.archives.PYTHON_SHA256,
    }


def _result(work, request, weights, shape, required):
    import numpy as np

    from .training_files import load_json
    from .training_tensors import read_tensors

    result = load_json(work / "result.json")
    if set(result) != {"runtime", "labels"}:
        raise ValueError("The CUDA worker returned an invalid result")
    count = shape[0] * shape[1]
    memory, receipt = _receipt(result["runtime"], required, count)
    arrays, meta = read_tensors(
        work / "labels.safetensors",
        sha256=result["labels"],
        max_bytes=count * 4 + 4096,
    )
    if (
        meta != {"request": request, "weights": weights}
        or set(arrays) != {"labels"}
        or arrays["labels"].dtype != np.dtype("int32")
        or arrays["labels"].shape != shape
        or np.any(arrays["labels"] < 0)
    ):
        raise ValueError("The CUDA labels do not match the selected model and image")
    return arrays["labels"], memory, receipt


def cellpose(pixels, settings, spec, scale, required, check=None):
    """Exchange exact, bounded numeric grids with the pinned CUDA installation."""
    from .remote_compute_windows import (
        MAX_JOB_MEMORY_BYTES,
        WindowsProcessJob,
        run_windows_subprocess,
    )
    from .training_tensors import write_tensors

    with worker("cellpose", check) as (prefix, env, work):
        digest = write_tensors(
            work / "pixels.safetensors",
            {"pixels": pixels},
            metadata={
                "profile": spec.profile_id,
                "settings": json.dumps(settings.to_dict(), allow_nan=False, sort_keys=True),
                "scale": repr(scale),
            },
        )
        code, _, _ = run_windows_subprocess(
            [*prefix, digest],
            cwd=work,
            environ=env,
            executable_resolver=lambda path: path,
            popen_factory=runtime_windows._spawn_external,
            job_factory=lambda: WindowsProcessJob(
                memory_bytes=MAX_JOB_MEMORY_BYTES, cpu_seconds=1200
            ),
            timeout_seconds=600,
            transfer_check=check,
            output_limit=256 * 1024,
        )
        if code == 2:
            raise MemoryError("Insufficient GPU memory. Reduce the batch size or choose CPU.")
        if code:
            raise ValueError("The verified NVIDIA worker could not finish Cellpose. Try CPU.")
        if check:
            check()
        return _result(work, digest, spec.sha256, pixels.shape[:2], required)
