"""Run a fixed training process without importing the ML stack into Loci's control worker."""

from __future__ import annotations

import math
import os
import stat
import subprocess
import sys
import time
from contextlib import ExitStack, contextmanager, suppress
from pathlib import Path

from .training_files import directory, identifier, load_json, save_json, validate_directory

PROGRESS = "loci.training-progress/v1"
STAGES = ("checking", "training", "validating", "checkpoint", "finished")
ERROR_MESSAGES = {
    "runtime": "Install the optional Torch worker for this build and restart Loci.",
    "memory": "The worker ran out of memory. Reduce the batch or patch size, or change targets.",
    "checkpoint": "The checkpoint or runtime changed. Check the worker before resuming.",
    "diverged": "Training became unstable. Inspect the examples or try a lower learning rate.",
    "storage": "The worker could not safely write the training files. Check space and permissions.",
    "device": "CUDA is unavailable or incompatible on the selected target.",
    "cancelled": "Training stopped. A committed epoch can be resumed.",
    "failed": "Training failed before publication. Verify the training set and worker.",
}


def error_key(exc):
    if isinstance(exc, InterruptedError):
        return "cancelled"
    if (
        isinstance(exc, (ImportError, ModuleNotFoundError))
        or "training runtime" in str(exc)
        or "optional training worker" in str(exc)
    ):
        return "runtime"
    if isinstance(exc, OSError):
        return "storage"
    if isinstance(exc, MemoryError) or "out of memory" in str(exc).lower():
        return "memory"
    if "CUDA" in str(exc):
        return "device"
    if "checkpoint" in str(exc).lower() or "saved random" in str(exc):
        return "checkpoint"
    if "nonfinite" in str(exc).lower() or "non-finite" in str(exc).lower():
        return "diverged"
    return "failed"


def check_progress(data, plan_digest):
    if (
        type(data) is not dict
        or data.get("schema") != PROGRESS
        or data.get("plan_sha256") != plan_digest
    ):
        raise ValueError("Training progress does not belong to this plan")
    counts = {
        "epoch",
        "epochs",
        "examples",
        "total",
        "checkpoint_epoch",
        "best_epoch",
        "peak_rss_bytes",
        "peak_cuda_bytes",
    }
    numbers = {"loss", "batch_seconds", "elapsed_seconds"}
    if (
        set(data) != counts | numbers | {"stage", "last", "plan_sha256", "schema"}
        or data["stage"] not in STAGES
    ):
        raise ValueError("Malformed training progress")

    def number(v, optional=False):
        if v is None and optional:
            return
        if type(v) not in (float, int) or not 0 <= v <= 1e30 or not math.isfinite(v):
            raise ValueError("Invalid progress statistic")

    for key in counts:
        if data[key] is None and key in {"best_epoch", "peak_rss_bytes", "peak_cuda_bytes"}:
            continue
        if type(data[key]) is not int or not 0 <= data[key] < 2**53:
            raise ValueError("Invalid training progress count")
    if (
        not 1 <= data["epochs"] <= 1000
        or data["epoch"] > data["epochs"]
        or data["checkpoint_epoch"] > data["epochs"]
        or data["examples"] > data["total"]
        or data["best_epoch"] is not None
        and not 1 <= data["best_epoch"] <= data["checkpoint_epoch"]
    ):
        raise ValueError("Invalid training progress order")
    for key in numbers:
        number(data[key], key != "elapsed_seconds")
    last = data["last"]
    if last is not None:
        if (
            type(last) is not dict
            or set(last) != {"epoch", "train_loss", "validation_loss"}
            or type(last["epoch"]) is not int
            or last["epoch"] != data["checkpoint_epoch"]
        ):
            raise ValueError("Invalid training progress history")
        number(last["train_loss"])
        number(last["validation_loss"], True)
    return data


class TrainingProgress:
    def __init__(self, output, plan_sha256):
        self.path = output / "progress.json"
        self.plan_sha256 = plan_sha256
        self.last = None
        self.stamp = 0

    def __call__(self, item):
        now = time.monotonic()
        if (
            item["stage"] != self.last
            or item["stage"] in ("checkpoint", "finished")
            or now - self.stamp >= 0.5
        ):
            data = {"schema": PROGRESS, "plan_sha256": self.plan_sha256, **item}
            save_json(self.path, check_progress(data, self.plan_sha256), replace=True)
            self.last, self.stamp = item["stage"], now


@contextmanager
def _supervisor(pid):
    if pid <= 0 or os.getppid() != pid:
        raise ValueError("Training supervisor is unavailable")
    if os.name != "nt":
        yield lambda: os.getppid() == pid
        return

    # Windows retains the original parent PID after exit. Pin that process once.
    import _winapi

    handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, pid)
    try:
        # A supervised fit gets a single byte only after Job Object assignment.
        # The standalone frozen-worker verifier uses the null device instead.
        if stat.S_ISFIFO(os.fstat(0).st_mode) and os.read(0, 1) != b"1":
            raise ValueError("Training supervisor is unavailable")

        def alive():
            try:
                return _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_TIMEOUT
            except OSError:
                return False

        yield alive
    finally:
        _winapi.CloseHandle(handle)


def child(arguments):
    if len(arguments) != 5 or arguments[2] not in ("start", "resume"):
        raise ValueError("Invalid worker arguments")
    path, sha, mode, token, supervisor = arguments
    identifier(sha, 64)
    identifier(token)
    with _supervisor(int(supervisor)) as alive:
        root = validate_directory(Path(path))
        output = directory(root, "output")

        def check():
            if not alive() or (root / ("stop-" + token)).exists():
                raise InterruptedError("Training was cancelled")

        try:
            check()
            from .training_fit import fit

            fit(
                directory(root, "inputs"),
                output,
                sha,
                resume=mode == "resume",
                check=check,
                progress=TrainingProgress(output, sha),
            )
        except Exception as exc:
            save_json(root / ("error-" + token + ".json"), {"code": error_key(exc)})
            return 1
    return 0


def _local_command():
    frozen = getattr(sys, "frozen", False)
    prefix = (
        [sys.executable, "--fit-training-v1"]
        if frozen
        else [sys.executable, "-B", "-m", "loci_engine.training_driver"]
    )
    env = {
        **os.environ,
        "OMP_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "CUBLAS_WORKSPACE_CONFIG": ":4096:8",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    cwd = None
    if os.name == "nt":
        cwd = Path(sys.executable).parent if frozen else Path(__file__).resolve().parents[1]
        env.pop("__PYVENV_LAUNCHER__", None)
        env.pop("PYTHONPATH", None)
        env.pop("PYTHONHOME", None)
        # Bypass the Windows venv redirector so getppid() sees this supervisor.
        base = getattr(sys, "_base_executable", sys.executable)
        if not frozen and os.path.normcase(base) != os.path.normcase(sys.executable):
            prefix[0] = base
            env["__PYVENV_LAUNCHER__"] = sys.executable
    return prefix, env, cwd


@contextmanager
def _process(prefix, arguments, env, cwd, spawn, stop):
    with ExitStack() as stack:
        job = None
        flags = 0
        if os.name == "nt":
            from .remote_compute_windows import WINDOWS_CREATION_FLAGS, WindowsProcessJob

            job = WindowsProcessJob()
            stack.callback(job.close)
            flags = WINDOWS_CREATION_FLAGS
        proc = spawn(
            [*prefix, *arguments],
            executable=prefix[0],
            stdin=subprocess.PIPE if job else subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            creationflags=flags,
            env=env,
            cwd=cwd,
        )
        try:
            if job:
                with proc.stdin:
                    job.assign(proc)
                    proc.stdin.write(b"1")
            try:
                yield proc
            finally:
                if proc.poll() is None:
                    save_json(stop, {"cancel": True})
                    with suppress(subprocess.TimeoutExpired):
                        proc.wait(timeout=5)
        finally:
            if proc.poll() is None:
                if job:
                    job.terminate()
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
            if stop.is_file() and not stop.is_symlink():
                stop.unlink()


def launch(root: Path, sha: str, token: str, *, device, resume, check, on_progress):
    """The supervisor handles cancellation even if a backend stops responding."""
    validate_directory(root)
    identifier(token)
    identifier(sha, 64)
    if type(device) is not str or device not in ("cpu", "cuda"):
        raise ValueError("Invalid training device")
    mode = "resume" if resume else "start"
    arguments = [str(root.absolute()), sha, mode, token, str(os.getpid())]
    stop = root / ("stop-" + token)
    error = root / ("error-" + token + ".json")
    progress = directory(root, "output") / "progress.json"
    if stop.exists() or error.exists():
        raise ValueError("This execution attempt already exists")
    check()
    last = None
    with ExitStack() as stack:
        if os.name == "nt" and device == "cuda":
            from .cuda_runtime import worker
            from .runtime_windows import _spawn_external

            prefix, env, cwd = stack.enter_context(worker("training", check))
            spawn = _spawn_external
            check()
        else:
            prefix, env, cwd = _local_command()
            spawn = subprocess.Popen
        proc = stack.enter_context(_process(prefix, arguments, env, cwd, spawn, stop))
        while proc.poll() is None:
            check()
            if progress.exists():
                try:
                    current = check_progress(load_json(progress), sha)
                except (FileNotFoundError, ValueError):
                    # An atomic replacement can race a read. Retry on the next tick.
                    current = None
                if current and current != last:
                    on_progress(current)
                    last = current
            try:
                proc.wait(timeout=0.25)
            except subprocess.TimeoutExpired:
                continue
        check()
        if proc.returncode:
            key = load_json(error).get("code") if error.exists() else "failed"
            raise ValueError(ERROR_MESSAGES.get(key, ERROR_MESSAGES["failed"]))
        current = check_progress(load_json(progress), sha)
        if current["stage"] != "finished":
            raise ValueError("The training worker stopped without committing its model")
        on_progress(current)
        return load_json(directory(root, "output") / "complete.json")


if __name__ == "__main__":
    raise SystemExit(child(sys.argv[1:]))
