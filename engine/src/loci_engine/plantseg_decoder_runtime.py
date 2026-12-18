"""Opt-in, verified PlantSeg Multicut runtime for Apple silicon macOS 14+ and Windows x64."""

import hashlib
import json
import os
import platform
import subprocess
import tempfile
import time
from contextlib import suppress
from importlib.resources import files
from pathlib import Path

import numpy as np

from . import runtime_windows
from . import tapenade_runtime as trusted
from .cellpose_backend import _default_model_home
from .method_runtime import _stop_child
from .plantseg_multicut import DECODER_PACKAGES, _decode
from .plantseg_ovules import digest
from .tapenade_backend import _bounded_read

MODEL_ID = "plantseg-ovules-ds1x"
LOCK_SHA256 = "e3384e326009dd139a906c803542253cb49af9e26b17742294351fd39a549202"
SITE_SHA256 = "271f095fdde46944aebc00b0a6b13347da179b5f58e1b8e65971ca8e794394a2"
WORKER_SHA256 = "962c1f0a96dfcb402b76f020df8d4815d9c67551b909a18854f73f7060f6a352"
ORIGINAL_WORKER_SHA256 = "17f843a90062753c9bec888befd02ac9748659661a160e687cd166192c35fefd"


def _distribution_identity(base_sha):
    if base_sha == runtime_windows.archives.BASE_SHA256:
        return {
            "python": "3.12.13",
            "platform": runtime_windows.PLATFORM,
            "base_libraries_sha256": base_sha,
            **runtime_windows.identity("plantseg", base_sha, SITE_SHA256, trusted.PYTHON_SHA256),
            "wheel_lock_sha256": runtime_windows.PROFILES["plantseg"].lock_sha256,
            "worker_sha256": WORKER_SHA256,
        }
    return {
        "python": "3.12.13",
        "platform": "macOS-arm64",
        "python_sha256": trusted.PYTHON_SHA256,
        "base_libraries_sha256": base_sha,
        "runtime_files_sha256": SITE_SHA256,
        "wheel_lock_sha256": LOCK_SHA256,
        "worker_sha256": WORKER_SHA256,
    }


def validate_runtime_distribution(identity):
    """Verify the immutable v1 execution identity on any platform, without opening files."""
    if not isinstance(identity, dict):
        raise ValueError("Missing PlantSeg decoder distribution identity.")
    base_sha = identity.get("base_libraries_sha256")
    if not runtime_windows.approved("plantseg", base_sha, trusted.APPROVED_BASES):
        raise ValueError("Unrecognized PlantSeg decoder distribution identity.")
    expected = _distribution_identity(base_sha)
    # Preserve the previous Mac worker identity for records saved before Windows support.
    if (
        base_sha in trusted.APPROVED_BASES
        and identity.get("worker_sha256") == ORIGINAL_WORKER_SHA256
    ):
        expected["worker_sha256"] = ORIGINAL_WORKER_SHA256
    if identity != expected:
        raise ValueError("Unrecognized PlantSeg decoder distribution identity.")


def supported():
    if os.name == "nt":
        return runtime_windows.supported() and "plantseg" in runtime_windows.SITE_DIGESTS
    major = platform.mac_ver()[0].split(".")[0]
    return trusted.supported() and major.isdecimal() and int(major) >= 14


def _store(create=False):
    root = _default_model_home() / "plantseg-ovules-multicut-v1"
    if os.name == "nt":
        return runtime_windows.store(root, create)
    if create:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if root.is_symlink():
        raise ValueError("PlantSeg requires a local runtime registration directory.")
    return root


def _registered():
    record = json.loads(_bounded_read(_store() / "runtime.json", 8192))
    if (
        not isinstance(record, dict)
        or set(record) != {"runtime", "directory"}
        or record["runtime"] != runtime_windows.local_site("plantseg", SITE_SHA256)
        or not isinstance(record["directory"], str)
        or not Path(record["directory"]).is_absolute()
    ):
        raise ValueError("Invalid PlantSeg runtime registration.")
    return Path(record["directory"])


def _publish(name, data):
    if name != "runtime.json":
        raise ValueError("Invalid PlantSeg registration destination.")
    root = _store(create=True)
    if os.name == "nt":
        return runtime_windows.publish(root, name, data)
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
            os.replace(tmp, root / name)
        finally:
            tmp.unlink(missing_ok=True)


def validate_runtime(directory, check=None):
    """Read and hash the interpreter and importable trees without executing them."""
    if os.name == "nt":
        return runtime_windows.validate("plantseg", directory, check)
    if not supported():
        raise ValueError("PlantSeg Multicut requires Apple silicon macOS 14 or later.")
    try:
        env = Path(directory).resolve(strict=True)
        python = (env / "bin/python").resolve(strict=True)
        base = python.parent.parent
        lib = base / "lib"
        site = env / "lib/python3.12/site-packages"
        if (
            python.name == "python3.12"
            and python.parent.name == "bin"
            and trusted.file_digest(python) == trusted.PYTHON_SHA256
            and not any(
                os.path.lexists(path)
                for path in (
                    base / "pyvenv.cfg",
                    base / "bin/pyvenv.cfg",
                    lib / "python312.zip",
                )
            )
            and (lib / "python3.12").resolve(strict=True) == lib / "python3.12"
            and site.resolve(strict=True) == site
            and (base_sha := trusted.tree_digest(lib, stdlib=True, cancel_check=check))
            in trusted.APPROVED_BASES
            and trusted.tree_digest(site, cancel_check=check) == SITE_SHA256
        ):
            return python, site, base_sha
    except InterruptedError:
        raise
    except (ValueError, OSError):
        pass
    raise ValueError("Select the verified PlantSeg CPython 3.12.13 decoder environment.")


def status():
    platform_supported = supported()
    ready = False
    if platform_supported:
        with suppress(OSError, ValueError):
            validate_runtime(_registered())
            ready = True
    return _status(platform_supported, ready)


def _status(platform_supported, ready):
    windows = os.name == "nt"
    return {
        "model_id": MODEL_ID,
        "component": "multicut-decoder",
        "platform_supported": platform_supported,
        "runtime_ready": ready,
        "ready": ready,
        "python": "3.12.13",
        "packages": dict(DECODER_PACKAGES),
        "runtime_files_sha256": runtime_windows.local_site("plantseg", SITE_SHA256),
        "wheel_lock_sha256": runtime_windows.PROFILES["plantseg"].lock_sha256
        if windows
        else LOCK_SHA256,
    }


def register_runtime(directory):
    env = Path(directory)
    if not env.is_absolute() or len(os.fsencode(env)) > 4096:
        raise ValueError("Choose an absolute PlantSeg decoder environment directory.")
    validate_runtime(env)
    _publish(
        "runtime.json",
        json.dumps(
            {
                "runtime": runtime_windows.local_site("plantseg", SITE_SHA256),
                "directory": str(env.resolve()),
            },
            ensure_ascii=False,
        ).encode(),
    )
    return _status(True, True)


def _worker_source():
    source = files("loci_engine").joinpath("plantseg_decoder_worker.py")
    try:
        data = _bounded_read(source, 16384)
    except (OSError, ValueError):
        raise ValueError("PlantSeg requires the packaged decoder worker source.") from None
    if hashlib.sha256(data).hexdigest() != WORKER_SHA256:
        raise ValueError("PlantSeg decoder program differs from its reviewed identity.")
    return data.decode("utf-8")


def _execute(python, site, work, boundary, check):
    command = [
        str(python),
        "-I",
        "-B",
        "-S",
        "-X",
        f"pycache_prefix={work / 'pycache'}",
        "-c",
        _worker_source(),
        str(site),
        str(os.getpid()),
        digest(boundary),
        *map(str, boundary.shape),
    ]
    env = {
        "HOME": str(work),
        "TMPDIR": str(work),
        "MPLCONFIGDIR": str(work),
        "PATH": "/usr/bin:/bin",
        "LANG": "en_US.UTF-8",
        "OMP_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "VECLIB_MAXIMUM_THREADS": "1",
    }
    boundary.tofile(work / "probabilities.f32")
    check()
    if os.name == "nt":
        runtime_windows.execute(command, work, env, check, 150, "PlantSeg", cpu_seconds=120)
    else:
        with subprocess.Popen(
            command,
            cwd=work,
            env=env,
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ) as child:
            try:
                deadline = time.monotonic() + 150
                while child.poll() is None:
                    check()
                    if time.monotonic() >= deadline:
                        raise TimeoutError("PlantSeg Multicut exceeded its CPU time budget.")
                    time.sleep(0.1)
                check()
                if child.returncode:
                    raise ValueError(
                        "The verified PlantSeg worker could not partition the boundary field."
                    )
            except BaseException:
                _stop_child(child)
                raise
    result = _bounded_read(work / "partition.u32", boundary.size * 4, exact_size=True)
    return np.frombuffer(result, dtype="<u4").reshape(boundary.shape)


def run_plantseg_decoder(prediction, raw_zyx, *, spacing_zyx_um, crop_zyx, cancel_check=None):
    """Verify the selected runtime, decode in isolation, measure on the original native grid."""

    from .research_tissue_integration import _native_lifetime

    def run_partition(boundary, check):
        try:
            directory = _registered()
        except (OSError, ValueError):
            raise ValueError("Install or select the verified PlantSeg Multicut runtime.") from None
        python, site, base_sha = validate_runtime(directory, check)
        with tempfile.TemporaryDirectory(prefix="loci-plantseg-multicut-") as temp:
            labels = _execute(python, site, Path(temp), boundary, check)
        return labels, dict(DECODER_PACKAGES), _distribution_identity(base_sha)

    with _native_lifetime() as supervisor:

        def check():
            supervisor()
            return cancel_check is not None and cancel_check()

        return _decode(
            prediction,
            raw_zyx,
            spacing_zyx_um=spacing_zyx_um,
            crop_zyx=crop_zyx,
            run_partition=run_partition,
            cancel_check=check,
        )
