"""Exercise real ensurepip, pip and subprocess isolation with two tiny offline wheels."""

import base64
import hashlib
import json
import os
import platform
import re
import subprocess
import sys
import time
import zipfile
from pathlib import Path

import pytest

from loci_engine.compute_installer import INSTALL_SCRIPT, VERIFY_SCRIPT

pytestmark = pytest.mark.skipif(os.name != "posix", reason="POSIX compute-node programs")
BASE = Path(sys.executable).resolve()
ENGINE = "loci_engine-0.2.0-py3-none-any.whl"
DEPENDENCY = "test_cpu-1.2.3-py3-none-any.whl"
WORKER = """
class RemoteWorkerError(RuntimeError):
    pass

def run_manifest(path):
    raise RemoteWorkerError("Remote worker requires an absolute request.json path")
"""
CLI = """
import argparse
parser = argparse.ArgumentParser()
sub = parser.add_subparsers()
sub.add_parser("remote-worker").add_argument("--request", required=True)
parser.parse_args()
"""


def _digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _wheel(path: Path, files: dict[str, str], requires: str = "") -> None:
    name, version, *_ = path.name.split("-")
    info = f"{name}-{version}.dist-info"
    files = {
        **files,
        f"{info}/WHEEL": "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
        f"{info}/METADATA": (
            f"Metadata-Version: 2.1\nName: {name.replace('_', '-')}\nVersion: {version}\n"
            + (f"Requires-Dist: {requires}\n" if requires else "")
        ),
    }
    record = []
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for filename, text in files.items():
            raw = text.encode()
            archive.writestr(filename, raw)
            sha = base64.urlsafe_b64encode(hashlib.sha256(raw).digest()).decode().rstrip("=")
            record.append(f"{filename},sha256={sha},{len(raw)}\n")
        archive.writestr(f"{info}/RECORD", "".join(record) + f"{info}/RECORD,,\n")


def _bundle(root: Path, *, worker: str = WORKER, requires: str = "test-cpu==1.2.3") -> None:
    root.mkdir(mode=0o700)
    folder = root / "wheels"
    folder.mkdir(mode=0o700)
    _wheel(
        folder / ENGINE,
        {
            "loci_engine/__init__.py": 'ENGINE_VERSION = "0.2.0"\n',
            "loci_engine/remote_worker.py": worker,
            "loci_engine/research_cli.py": CLI,
        },
        requires,
    )
    _wheel(folder / DEPENDENCY, {"test_cpu/__init__.py": "VALUE = 42\n"})
    _manifest(root)


def _manifest(root: Path) -> None:
    doc = {
        "schema": "loci.compute-bundle/v1",
        "python": f"{sys.version_info.major}.{sys.version_info.minor}",
        "arch": "x86_64",
        "glibc": "2.34",
        "engine_version": "0.2.0",
        "wheels": [
            {"name": f.name, "size": f.stat().st_size, "sha256": _digest(f)}
            for f in sorted((root / "wheels").iterdir())
        ],
    }
    (root / "manifest.json").write_text(json.dumps(doc), encoding="utf-8")


@pytest.fixture
def bundle(tmp_path: Path) -> Path:
    root = tmp_path.resolve() / "bundle"
    _bundle(root)
    return root


def _command(
    root: Path,
    *,
    expected: str | None = None,
    manifest: str | None = None,
    base: str | None = None,
    script: str | None = None,
    simulate_linux: bool = True,
) -> list[str]:
    program = script or (INSTALL_SCRIPT if expected is None else VERIFY_SCRIPT)
    libc, version = platform.libc_ver()
    if simulate_linux and not (
        sys.platform == "linux"
        and platform.machine() == "x86_64"
        and libc == "glibc"
        and tuple(map(int, version.split("."))) >= (2, 34)
    ):
        # Exercise the same checks on macOS and older Linux CI hosts. Override
        # only kernel/libc discovery inside this test subprocess.
        program = program.replace(
            "def platform_check():", "def platform_check():\n    return (2, 34)"
        )
    return [
        str(BASE),
        "-I",
        "-B",
        "-c",
        program,
        str(root),
        manifest or _digest(root / "manifest.json"),
        base or _digest(BASE),
        *([] if expected is None else [expected]),
    ]


def _run(root: Path, **kwargs) -> subprocess.CompletedProcess:
    env = {
        "PATH": str(root),
        "HOME": str(root),
        "PYTHONPATH": str(root.parent),
        "PIP_CONFIG_FILE": str(root.parent / "pip.conf"),
        "PIP_TARGET": str(root.parent / "escaped"),
        "PIP_REQUIRE_VIRTUALENV": "true",
    }
    return subprocess.run(
        _command(root, **kwargs), env=env, capture_output=True, timeout=90, text=True, check=False
    )


def _reject(result: subprocess.CompletedProcess, reason: str | None = None) -> None:
    assert result.returncode != 0 and result.stdout == ""
    assert re.fullmatch(r"[A-Za-z -]{1,100}\.\n", result.stderr)
    if reason:
        assert reason in result.stderr


def _success(root: Path, **kwargs) -> dict:
    result = _run(root, **kwargs)
    assert result.returncode == 0, result.stderr
    assert result.stderr == ""
    receipt = json.loads(result.stdout)
    assert set(receipt) == {"schema", "runtime_sha256", "installed_bytes", "reused", "files"}
    assert receipt["schema"] == "loci.compute-install/v1"
    return receipt


def test_offline_install_isolation_inventory_and_immutable_reuse(bundle):
    root = bundle
    (root.parent / "sitecustomize.py").write_text("raise SystemExit(33)")
    (root.parent / "pip.conf").write_text(f"[install]\ntarget = {root.parent / 'escaped'}\n")
    _reject(_run(root, expected="a" * 64), "missing")
    receipt = _success(root)
    assert not (root.parent / "escaped").exists()
    assert receipt["reused"] is False
    runtime = root / "runtime"
    files = [path for path in runtime.rglob("*") if path.is_file()]
    assert receipt["installed_bytes"] == sum(path.stat().st_size for path in files)
    assert receipt["files"] == len(files)
    marker = runtime / "inventory.json"
    expected = _digest(marker)
    assert receipt["runtime_sha256"] == expected
    entries = json.loads(marker.read_bytes())["entries"]
    assert {row[0] for row in entries} == {
        str(path.relative_to(runtime)) for path in runtime.rglob("*") if path != marker
    }
    assert not any(path.is_symlink() for path in runtime.rglob("*"))
    before = {path: path.stat().st_mtime_ns for path in files}
    executable = runtime / "bin/python"
    for args, text in [
        (["--version"], "Python 3."),
        (["-m", "loci_engine.research_cli", "remote-worker", "--help"], "--request"),
        (
            ["-c", "import sys, test_cpu; print(test_cpu.VALUE, sys.flags.isolated, sys.prefix)"],
            f"42 1 {runtime}",
        ),
    ]:
        result = subprocess.run(
            [executable, *args],
            cwd=root.parent,
            env={"PYTHONPATH": str(root.parent)},
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        )
        assert text in result.stdout
    reused = {**receipt, "reused": True}
    assert _success(root) == _success(root, expected=expected) == reused
    assert before == {path: path.stat().st_mtime_ns for path in files}

    # A queued read must bind the mode seen by the scanner to the descriptor it hashes.
    mode = executable.stat().st_mode & 0o777
    change_mode = VERIFY_SCRIPT.replace(
        "    before = path.lstat() if scanned",
        "    if scanned is not None and path.name == 'python':\n"
        "        path.chmod(scanned.st_mode ^ 0o200)\n"
        "    before = path.lstat() if scanned",
    )
    _reject(_run(root, expected=expected, script=change_mode))
    assert executable.stat().st_mode & 0o777 == mode ^ 0o200
    executable.chmod(mode)
    assert _success(root, expected=expected) == reused
    _reject(_run(root, expected="a" * 64), "changed")
    changed = runtime / "new.py"
    changed.write_text("pass")
    _reject(_run(root), "changed")
    changed.unlink()
    saved = executable.read_bytes()
    sentinel = root.parent / "ran"
    executable.write_text(f"#!{BASE} -IBS\nopen({str(sentinel)!r},'x')\n")
    _reject(_run(root, expected=expected), "changed")
    _reject(_run(root), "changed")
    forged = json.loads(marker.read_bytes())
    row = next(row for row in forged["entries"] if row[0] == "bin/python")
    row[2:] = [executable.stat().st_size, _digest(executable)]
    marker.write_text(json.dumps(forged, sort_keys=True, separators=(",", ":")))
    _reject(_run(root), "changed")
    assert not sentinel.exists()
    executable.write_bytes(saved)
    marker.write_text("{}")
    _reject(_run(root, expected=expected), "changed")
    assert marker.read_text() == "{}"


def test_inventory_reader_failure_does_not_publish_a_partial_worker(bundle):
    script = INSTALL_SCRIPT.replace(
        "    before = path.lstat() if scanned",
        "    if scanned is not None and path.name == 'pyvenv.cfg':\n"
        "        raise Refusal('Inventory read interrupted.')\n"
        "    before = path.lstat() if scanned",
    )
    _reject(_run(bundle, script=script), "Inventory read interrupted")
    assert {path.name for path in bundle.iterdir()} == {"manifest.json", "wheels"}


def test_refuse_unpinned_mismatched_incompatible_or_busy_before_writing(bundle):
    import fcntl

    root = bundle
    assert len(INSTALL_SCRIPT.encode()) < 35 * 1024
    if sys.platform != "linux":
        _reject(_run(root, simulate_linux=False), "Unsupported compute node")
    _reject(_run(root, base="0" * 64), "Base Python")
    _reject(_run(root, manifest="0" * 64), "manifest identity")
    low_space = INSTALL_SCRIPT.replace("shutil.disk_usage(root).free", "0")
    _reject(_run(root, script=low_space), "Insufficient free space")
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        _reject(_run(root), "lock unavailable")
    finally:
        os.close(fd)
    manifest = root / "manifest.json"
    raw = manifest.read_text()
    for key, bad in [("arch", "arm64"), ("glibc", "2.99"), ("python", "3.14")]:
        manifest.write_text(json.dumps({**json.loads(raw), key: bad}))
        _reject(_run(root), "Incompatible")
    older = INSTALL_SCRIPT.replace("libc = platform_check()", "libc = (2, 28)")
    manifest.write_text(raw)
    _reject(_run(root, script=older), "Incompatible")
    manifest.write_text('{"wheels":[],' + raw[1:])
    _reject(_run(root))
    for key, bad in [("name", "../a.whl"), ("size", True), ("size", -1), ("sha256", "a" * 64)]:
        doc = json.loads(raw)
        doc["wheels"][0][key] = bad
        manifest.write_text(json.dumps(doc))
        _reject(_run(root))
    manifest.write_text(raw)
    wheel = root / "wheels" / DEPENDENCY
    wheel.write_bytes(b"x" * wheel.stat().st_size)
    _reject(_run(root), "Wheel identity")
    assert set(root.iterdir()) == {root / "wheels", manifest}


def test_refuse_links_unsafe_archives_unknown_files_and_incomplete_runtime(bundle):
    root = bundle
    alias = root.parent / "alias"
    alias.symlink_to(root)
    _reject(_run(alias))
    root.chmod(0o755)
    _reject(_run(root))
    root.chmod(0o700)
    wheel = root / "wheels" / DEPENDENCY
    outside = root.parent / "original"
    wheel.rename(outside)
    wheel.symlink_to(outside)
    _reject(_run(root))
    wheel.unlink()
    wheel.hardlink_to(outside)
    _reject(_run(root))
    wheel.unlink()
    outside.rename(wheel)
    runtime = root / "runtime"
    runtime.symlink_to(root.parent)
    _reject(_run(root))
    runtime.unlink()
    runtime.mkdir(mode=0o700)
    _reject(_run(root))
    assert runtime.is_dir() and not list(runtime.iterdir())
    runtime.rmdir()
    for item in [root / ".install-unknown", root / "wheels" / "unknown"]:
        item.write_text("retained")
        _reject(_run(root))
        assert item.read_text() == "retained"
        item.unlink()
    for name in ["../escape", "sitecustomize.py", "evil.pth", "a\\bad"]:
        _wheel(wheel, {name: "import os"})
        _manifest(root)
        _reject(_run(root))
    assert not runtime.exists() and not (root.parent / "escape").exists()


@pytest.mark.parametrize(
    ("kwargs", "reason"),
    [
        ({"requires": "test-cpu==1.2.4"}, "dependencies failed"),
        ({"worker": WORKER.replace("raise RemoteWorkerError", "return str")}, "self-test failed"),
    ],
)
def test_failed_installation_does_not_publish_or_replace_neighbor(tmp_path, kwargs, reason):
    parent = tmp_path.resolve()
    prior = parent / "older-runtime"
    prior.write_text("in use")
    root = parent / "new-runtime"
    _bundle(root, **kwargs)
    _reject(_run(root), reason)
    assert {path.name for path in root.iterdir()} == {"manifest.json", "wheels"}
    assert prior.read_text() == "in use"


def test_cancel_during_worker_self_test_cleans_only_this_stage(tmp_path):
    root = tmp_path.resolve() / "cancel"
    _bundle(
        root,
        worker=(
            "from pathlib import Path\nimport signal\n"
            "Path('waiting').touch()\nsignal.pause()\n" + WORKER
        ),
    )
    with subprocess.Popen(
        _command(root), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    ) as process:
        try:
            deadline = time.monotonic() + 60
            while not list(root.glob(".install-*/waiting")):
                assert process.poll() is None and time.monotonic() < deadline
                time.sleep(0.05)
        finally:
            if process.poll() is None:
                process.terminate()
            out, err = process.communicate(timeout=10)
    assert process.returncode != 0 and not out and err == "Worker preparation interrupted.\n"
    assert {path.name for path in root.iterdir()} == {"manifest.json", "wheels"}
