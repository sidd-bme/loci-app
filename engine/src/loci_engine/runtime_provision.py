"""Install explicitly selected, hash-locked local runtimes."""

import errno
import hashlib
import io
import json
import os
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
import time
from collections.abc import Callable
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType

from . import runtime_provision_assets as assets
from . import runtime_windows
from .cellpose_backend import _default_model_home
from .method_runtime import _stop_child
from .tapenade_backend import _bounded_read
from .tapenade_runtime import PUBLISHER_BASE_SHA256, PYTHON_SHA256, file_digest, tree_digest


def _directory(path):
    if os.name == "nt":
        return runtime_windows.store(path, create=True)
    path.mkdir(mode=0o700, exist_ok=True)
    if path.is_symlink() or not path.is_dir():
        raise ValueError("Runtime setup requires private regular storage directories.")
    return path


def _ticket(install_id):
    if not isinstance(install_id, str) or not re.fullmatch(r"[a-f0-9]{32}", install_id):
        raise ValueError("Invalid runtime setup identifier.")
    return f"operation-{install_id}"


def _write_state(operation, state):
    if os.name == "nt":
        # A separate status worker can briefly pin the previous progress file.
        return runtime_windows.publish(
            operation, "state.json", json.dumps(state).encode(), wait_for_readers=True
        )
    path = None
    try:
        with tempfile.NamedTemporaryFile(dir=operation, delete=False) as f:
            path = Path(f.name)
            f.write(json.dumps(state).encode())
        os.replace(path, operation / "state.json")
    finally:
        if path:
            path.unlink(missing_ok=True)


@contextmanager
def _lock(path, *, wait=True):
    if os.name == "nt":
        import msvcrt

        from .windows_files import directory, open_regular, staged_file

        with directory(path.parent, private_leaf=True) as parent:
            try:
                fd = open_regular(parent.fd, path.name)
            except FileNotFoundError:
                with (
                    suppress(FileExistsError),
                    staged_file(parent.fd, path.name, check=parent.verify),
                ):
                    pass
                fd = open_regular(parent.fd, path.name)
            try:
                parent.verify()
                try:
                    msvcrt.locking(fd, msvcrt.LK_LOCK if wait else msvcrt.LK_NBLCK, 1)
                except OSError:
                    raise ValueError("Another runtime installation is in progress.") from None
                yield fd
            finally:
                os.close(fd)
        return
    import fcntl

    fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CREAT, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("Invalid runtime setup lock.")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            raise ValueError("Another runtime installation is in progress.") from None
        yield fd
    finally:
        os.close(fd)


def _archive(cache, asset):
    # Hold the same verified bytes throughout extraction. A cache replacement
    # between the earlier acquisition step and bootstrap cannot introduce code.
    data = _bounded_read(cache / asset.name, asset.size, exact_size=True)
    if hashlib.sha256(data).hexdigest() != asset.sha256:
        raise ValueError("Cached runtime bootstrap archive identity changed")
    return tarfile.open(fileobj=io.BytesIO(data), mode="r:gz")


def _unpack(cache, stage, build, check):
    with _archive(cache, assets.UV) as archive:
        member = archive.getmember("uv-aarch64-apple-darwin/uv")
        if not member.isfile() or member.size > 64 * 1024**2:
            raise ValueError("Unexpected uv release member.")
        with archive.extractfile(member) as src, (stage / "uv").open("xb") as dst:
            shutil.copyfileobj(src, dst, 1024**2)
    if file_digest(stage / "uv") != assets.UV_BINARY_SHA256:
        raise ValueError("Unexpected uv binary identity.")
    (stage / "uv").chmod(0o700)
    check()
    with _archive(cache, assets.PYTHON) as archive:
        size = 0
        for count, member in enumerate(archive, 1):
            check()
            size += member.size
            if (
                count > 2000
                or size > 64 * 1024**2
                or not member.name.startswith("python/")
                or not (member.isfile() or member.issym())
            ):
                raise ValueError("Unexpected CPython release member.")
            archive.extract(member, build, filter="data")
    python = build / "python/bin/python3.12"
    if file_digest(python) != PYTHON_SHA256 or (
        tree_digest(build / "python/lib", stdlib=True, cancel_check=check) != PUBLISHER_BASE_SHA256
    ):
        raise ValueError("Extracted publisher CPython differs from the reviewed distribution.")
    return python


def _run_uv(stage, args, check, leases):
    # The child can only use the supplied local interpreter, local wheels and
    # a fresh private cache. Never read any user or project uv/pip configuration.
    env = {
        "HOME": str(stage),
        "TMPDIR": str(stage),
        "PATH": "/usr/bin:/bin",
        "LANG": "en_US.UTF-8",
        "UV_NO_CONFIG": "1",
        "UV_OFFLINE": "1",
        "UV_PYTHON_DOWNLOADS": "never",
        "UV_CACHE_DIR": str(stage / "uv-cache"),
        "UV_LINK_MODE": "hardlink",
        "UV_NO_PROGRESS": "1",
        "UV_CONCURRENT_INSTALLS": "2",
    }
    with subprocess.Popen(
        [str(stage / "uv"), *map(str, args)],
        cwd=stage,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        # A parent crash must not allow a new setup to remove this child's scratch.
        pass_fds=leases,
    ) as child:
        try:
            end = time.monotonic() + 300
            while child.poll() is None:
                check()
                if time.monotonic() >= end:
                    raise TimeoutError("Runtime offline installation exceeded its time budget.")
                time.sleep(0.1)
            check()
            if child.returncode:
                raise ValueError(
                    "Verified uv could not install the pinned offline runtime environment."
                )
        except BaseException:
            _stop_child(child)
            raise


def _remove_build(path):
    if os.name == "nt":
        from .windows_paths import extended_local_path

        if path.is_junction() or path.is_symlink():
            raise ValueError("Invalid runtime setup staging directory.")
        path = extended_local_path(path)
    shutil.rmtree(path)


@contextmanager
def _install_stage(root):
    temporary = tempfile.TemporaryDirectory(prefix="stage-", dir=root)
    stage = Path(temporary.name)
    identity = stage.stat()
    try:
        (stage / ".provision-stage").touch()
        yield stage
    finally:
        try:
            temporary.cleanup()
        except OSError as exc:
            # Finder can add metadata between the last unlink and rmdir. Retry
            # cleanup only on the directory we created, never a replacement.
            if exc.errno != errno.ENOTEMPTY or not os.path.samestat(identity, stage.lstat()):
                raise
            _remove_build(stage)


def _recover(root, registered):
    # Only directories created by this installer carry these names and marker.
    for path in root.glob("build-*"):
        if path.is_symlink() or (os.name == "nt" and path.is_junction()):
            continue
        if not (path / ".incomplete").is_file():
            continue
        if registered == path / "env":
            (path / ".incomplete").unlink()
        else:
            _remove_build(path)
    for path in root.glob("stage-*"):
        if path.is_dir() and not path.is_symlink() and (path / ".provision-stage").is_file():
            _remove_build(path)


@dataclass(frozen=True)
class RuntimeInstaller:
    """One built-in profile; RPC callers may only select its documented operations."""

    name: str
    backend: ModuleType
    status: Callable
    lock_sha256: str
    wheel_count: int
    total_bytes: int
    required_free_bytes: int

    def __post_init__(self):
        if os.name == "nt":
            profile = runtime_windows.PROFILES[self.name]
            for field in ("lock_sha256", "wheel_count", "total_bytes", "required_free_bytes"):
                object.__setattr__(self, field, getattr(profile, field))

    def _root(self, create=False):
        home = _default_model_home()
        root = home / f"{self.name}-provision-v1"
        if os.name == "nt":
            return runtime_windows.store(root, create)
        if create:
            home.mkdir(parents=True, exist_ok=True)
            return _directory(root)
        if root.is_symlink():
            raise ValueError("Invalid runtime setup storage.")
        return root

    def plan(self):
        root = self._root()
        while not root.exists():
            root = root.parent
        return {
            "model_id": self.backend.MODEL_ID,
            "platform_supported": self.backend.supported(),
            "download_bytes": self.total_bytes,
            "required_free_bytes": self.required_free_bytes,
            "available_bytes": shutil.disk_usage(root).free,
        }

    def _state(self, state="pending", phase="pending", completed=0):
        return {
            "state": state,
            "phase": phase,
            "completed_bytes": completed,
            "total_bytes": self.total_bytes,
        }

    def _require_supported(self):
        if not self.backend.supported():
            if self.name == "cuda":
                raise ValueError(
                    "CUDA requires a compatible NVIDIA adapter and driver on Windows x64."
                )
            raise ValueError("This CPU runtime needs Apple silicon macOS or Windows x64.")

    def progress(self, install_id):
        op = self._root() / _ticket(install_id)
        self._require_supported()
        if op.is_symlink() or (os.name == "nt" and op.is_junction()):
            raise ValueError("Invalid runtime setup identifier.")
        try:
            record = json.loads(_bounded_read(op / "state.json", 512))
        except FileNotFoundError:
            return self._state("cancelled" if (op / "cancel").exists() else "pending")
        if (
            not isinstance(record, dict)
            or set(record) != set(self._state())
            or (
                record["state"] not in {"pending", "running", "succeeded", "cancelled", "failed"}
                or record["phase"]
                not in {"pending", "download", "unpack", "install", "verify", "ready"}
                or record["total_bytes"] != self.total_bytes
                or type(record["completed_bytes"]) is not int
                or not 0 <= record["completed_bytes"] <= self.total_bytes
            )
        ):
            raise ValueError("Invalid runtime setup progress record.")
        return record

    def cancel(self, install_id):
        name = _ticket(install_id)
        self._require_supported()
        root = self._root(create=True)
        op = _directory(root / name)
        with _lock(op / "commit.lock"):
            if self.progress(install_id)["state"] in {"succeeded", "failed"}:
                return {"cancel_requested": False}
            if os.name == "nt":
                runtime_windows.publish(op, "cancel", b"")
                return {"cancel_requested": True}
            fd = os.open(
                op / "cancel", os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600
            )
            os.close(fd)
        return {"cancel_requested": True}

    def _registered(self):
        try:
            return self.backend._registered()
        except (OSError, ValueError):
            return None

    def provision(self, install_id):
        from .research_tissue_integration import _native_lifetime

        name = _ticket(install_id)
        self._require_supported()
        root = self._root(create=True)
        op = _directory(root / name)
        deadline = time.monotonic() + 1800
        with (
            # Bound the combined disk/CPU budget across profiles and retain the
            # per-profile lease used by earlier Spotiflow installers.
            _lock(root.parent / ".runtime-provision.lock", wait=False) as shared_lease,
            _lock(root / "installation.lock", wait=False) as profile_lease,
            _native_lifetime() as supervisor,
        ):
            leases = (shared_lease, profile_lease)

            def check():
                supervisor()
                if time.monotonic() >= deadline:
                    raise TimeoutError("Runtime setup exceeded its 30-minute budget.")
                if (op / "cancel").exists():
                    raise InterruptedError("Runtime installation was cancelled.")

            phase = "verify"
            completed = 0
            candidate = None
            published = False
            try:
                check()
                _write_state(op, self._state("running", phase))
                registered = self._registered()
                _recover(root, registered)
                if registered is not None:
                    ready = False
                    try:
                        self.backend.validate_runtime(registered, check)
                        ready = True
                    except (ValueError, FileNotFoundError):
                        check()
                    if ready:
                        with _lock(op / "commit.lock"):
                            check()
                            _write_state(op, self._state("succeeded", "ready", self.total_bytes))
                        return self.status()
                if self.plan()["available_bytes"] < self.required_free_bytes:
                    gib = self.required_free_bytes / 1024**3
                    raise ValueError(
                        f"Runtime setup requires {gib:g} GiB of available local storage."
                    )
                raw, downloads = self.manifest()
                if sum(a.size for a in downloads) != self.total_bytes:
                    raise ValueError("Unexpected runtime download manifest.")
                cache = _directory(root / "downloads")
                for part in cache.glob(".part-*"):
                    part.unlink()
                phase = "download"
                _write_state(op, self._state("running", phase))
                last = 0.0

                def update(part):
                    nonlocal last
                    now = time.monotonic()
                    if now - last >= 0.25:
                        _write_state(op, self._state("running", phase, completed + part))
                        last = now

                for asset in downloads:
                    assets.acquire(asset, cache, check, update)
                    completed += asset.size
                phase = "unpack"
                _write_state(op, self._state("running", phase, completed))
                candidate = Path(tempfile.mkdtemp(prefix="build-", dir=root))
                (candidate / ".incomplete").touch()
                env = candidate / "env"

                def installing():
                    nonlocal phase
                    phase = "install"
                    _write_state(op, self._state("running", phase, completed))

                if os.name == "nt":
                    runtime_windows.build_site(self.name, cache, env, check, on_install=installing)
                else:
                    with _install_stage(root) as stage:
                        python = _unpack(cache, stage, candidate, check)
                        installing()
                        lock = stage / "requirements.txt"
                        lock.write_bytes(raw)
                        _run_uv(
                            stage, ["venv", "--offline", "--python", python, env], check, leases
                        )
                        _run_uv(
                            stage,
                            [
                                "pip",
                                "install",
                                "--offline",
                                "--no-index",
                                "--no-deps",
                                "--only-binary",
                                ":all:",
                                "--require-hashes",
                                "--find-links",
                                cache,
                                "--python",
                                env / "bin/python",
                                "-r",
                                lock,
                            ],
                            check,
                            leases,
                        )
                phase = "verify"
                _write_state(op, self._state("running", phase, completed))
                self.backend.validate_runtime(env, check)
                with _lock(op / "commit.lock"):
                    check()
                    self.backend._publish(
                        "runtime.json",
                        json.dumps(
                            {
                                "runtime": runtime_windows.local_site(
                                    self.name, self.backend.SITE_SHA256
                                ),
                                "directory": str(env),
                            }
                        ).encode(),
                    )
                    published = True
                    _write_state(op, self._state("succeeded", "ready", completed))
                (candidate / ".incomplete").unlink()
                return self.status()
            except BaseException as exc:
                if not published:
                    with suppress(OSError):
                        _write_state(
                            op,
                            self._state(
                                "cancelled" if isinstance(exc, InterruptedError) else "failed",
                                phase,
                                completed,
                            ),
                        )
                if isinstance(exc, OSError) and not isinstance(
                    exc, (InterruptedError, TimeoutError)
                ):
                    if phase in {"install", "unpack"}:
                        raise ValueError(
                            "Could not finish local runtime setup. Check storage space and "
                            "write access, then retry to reuse the verified downloads."
                        ) from None
                    raise ValueError(
                        "Runtime setup could not access its official downloads or local storage. "
                        "Retry to reuse verified files."
                    ) from None
                raise
            finally:
                if candidate is not None and not published:
                    _remove_build(candidate)

    def manifest(self):
        if os.name == "nt":
            return runtime_windows.manifest(self.name)
        return assets.manifest(self.name, self.lock_sha256, self.wheel_count)
