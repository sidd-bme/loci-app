"""Windows x64 NTFS MindGrab tests: cross-platform synthetic checks plus native Windows cases."""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
import platform
import stat
import struct
import subprocess
import sys
import time
import types
import zipfile
from pathlib import Path

import numpy as np
import pytest

from loci_engine import mindgrab, remote_compute_windows, runtime_windows
from loci_engine.medical_image import export_medical, read_medical
from loci_engine.quantitative import Geometry
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.resource_limits import process_alive

windows = pytest.mark.skipif(os.name != "nt", reason="Requires native Windows NTFS")


def _build_zip(entries: list[tuple[str | zipfile.ZipInfo, bytes]]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for item, data in entries:
            zf.writestr(item, data)
    return buf.getvalue()


def _synthetic_windows_spec(archive_bytes: bytes, binary_bytes: bytes) -> mindgrab.RuntimeSpec:
    return mindgrab.RuntimeSpec(
        platform="windows-x86_64",
        archive_format="zip",
        archive_name=mindgrab.WINDOWS_ARCHIVE_NAME,
        archive_size=len(archive_bytes),
        archive_sha256=hashlib.sha256(archive_bytes).hexdigest(),
        binary_member=mindgrab.WINDOWS_BINARY_MEMBER,
        binary_name="brainchop-mindgrab.exe",
        binary_size=len(binary_bytes),
        binary_sha256=hashlib.sha256(binary_bytes).hexdigest(),
    )


def _sample_runtime(spec: mindgrab.RuntimeSpec) -> dict:
    return {
        "archive_sha256": spec.archive_sha256,
        "executable_sha256": spec.binary_sha256,
        "upstream": "neuroneural/brainchop-core",
        "tag": "v" + mindgrab.VERSION,
        "member": spec.binary_member,
        "platform": spec.platform,
        "backend": "cpu",
        "threads": 2,
        "turbo": False,
        "border_mm": 0,
    }


def test_pinned_windows_and_mac_specs_and_cross_platform_identity_validation():
    assert mindgrab.WINDOWS_ARCHIVE_URL == (
        "https://github.com/neuroneural/brainchop-core/releases/download/v1.1.3/"
        "brainchop-1.1.3-windows-x86_64.zip"
    )
    assert mindgrab.WINDOWS_ARCHIVE_SIZE == 12_351_657
    assert (
        mindgrab.WINDOWS_ARCHIVE_SHA256
        == "34204c4a781068ab35c7ad4045817cf3f90e4c6aa4284131350ab793cdcab131"
    )
    assert mindgrab.WINDOWS_BINARY_MEMBER == "brainchop-1.1.3-windows-x86_64/brainchop-mindgrab.exe"
    assert mindgrab.WINDOWS_BINARY_SIZE == 7_489_304
    assert (
        mindgrab.WINDOWS_BINARY_SHA256
        == "07ffde595db377135cce94003b492d40a8aeabd45295cd227d688d9e503b728d"
    )
    assert mindgrab.WINDOWS_RUNTIME.platform == "windows-x86_64"
    assert mindgrab.MACOS_RUNTIME.platform == "macos-arm64"
    assert mindgrab.MACOS_RUNTIME.archive_size == mindgrab.ARCHIVE_SIZE == 2_812_019
    assert mindgrab.MACOS_RUNTIME.binary_size == mindgrab.BINARY_SIZE == 952_272

    mac_rt = _sample_runtime(mindgrab.MACOS_RUNTIME)
    win_rt = _sample_runtime(mindgrab.WINDOWS_RUNTIME)
    assert mindgrab.validate_runtime_identity(mac_rt) == mindgrab.MACOS_RUNTIME
    assert mindgrab.validate_runtime_identity(win_rt) == mindgrab.WINDOWS_RUNTIME

    # Reject mixed Mac/Windows pins, CUDA, turbo, altered threads/border, or extra keys.
    for key in ("archive_sha256", "executable_sha256", "member", "platform"):
        with pytest.raises(ValueError, match="pinned|Unknown"):
            mindgrab.validate_runtime_identity({**win_rt, key: mac_rt[key]})
        with pytest.raises(ValueError, match="pinned|Unknown"):
            mindgrab.validate_runtime_identity({**mac_rt, key: win_rt[key]})
    for bad in (
        {**win_rt, "backend": "cuda"},
        {**win_rt, "turbo": True},
        {**win_rt, "turbo": 0},
        {**win_rt, "threads": 4},
        {**win_rt, "threads": True},
        {**win_rt, "border_mm": 1},
        {**win_rt, "extra": "nope"},
        {"platform": "linux-x86_64"},
    ):
        with pytest.raises(ValueError):
            mindgrab.validate_runtime_identity(bad)


def test_host_validation_windows_x86_64_v3_and_macos(monkeypatch):
    # macOS Apple silicon 13.2+ accepted; Intel or 13.1 rejected.
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    monkeypatch.setattr(platform, "machine", lambda: "arm64")
    monkeypatch.setattr(platform, "mac_ver", lambda: ("13.2", ("", "", ""), "arm64"))
    assert mindgrab._host() == mindgrab.MACOS_RUNTIME

    monkeypatch.setattr(platform, "mac_ver", lambda: ("13.1", ("", "", ""), "arm64"))
    with pytest.raises(ValueError, match="Apple silicon"):
        mindgrab._host()
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    monkeypatch.setattr(platform, "mac_ver", lambda: ("15.0", ("", "", ""), "x86_64"))
    with pytest.raises(ValueError, match="Apple silicon"):
        mindgrab._host()

    # Windows native x64 with full x86-64-v3 accepted.
    monkeypatch.setattr(platform, "system", lambda: "Windows")
    monkeypatch.setattr(platform, "machine", lambda: "AMD64")
    monkeypatch.setattr(mindgrab, "_windows_native_x64", lambda: True)
    monkeypatch.setattr(mindgrab, "_windows_processor_feature", lambda _fid: True)
    assert mindgrab._host() == mindgrab.WINDOWS_RUNTIME

    # Missing any required x86-64-v3 feature (including AVX2=40) rejected.
    for missing in mindgrab._WINDOWS_X86_64_V3_FEATURES:
        monkeypatch.setattr(mindgrab, "_windows_processor_feature", lambda fid, m=missing: fid != m)
        with pytest.raises(ValueError, match="x86-64-v3"):
            mindgrab._host()

    # Non-native x64 (emulated/WOW64) or ARM64 rejected.
    monkeypatch.setattr(mindgrab, "_windows_processor_feature", lambda _fid: True)
    monkeypatch.setattr(mindgrab, "_windows_native_x64", lambda: False)
    with pytest.raises(ValueError, match="native 64-bit Windows x64"):
        mindgrab._host()

    monkeypatch.setattr(mindgrab, "_windows_native_x64", lambda: True)
    monkeypatch.setattr(platform, "machine", lambda: "ARM64")
    with pytest.raises(ValueError, match="native 64-bit Windows x64"):
        mindgrab._host()

    # Linux rejected.
    monkeypatch.setattr(platform, "system", lambda: "Linux")
    with pytest.raises(ValueError, match="Apple silicon|Windows x64"):
        mindgrab._host()


def test_zip_runtime_extracts_only_pinned_member_without_unrestricted_extraction(
    tmp_path, monkeypatch
):
    root = tmp_path.resolve()
    scratch = root / "scratch"
    scratch.mkdir()
    binary_bytes = b"MZ" + b"synthetic-mindgrab-exe-payload" * 32
    archive_bytes = _build_zip(
        [
            ("brainchop-1.1.3-windows-x86_64/build.json", b'{"version":"1.1.3"}'),
            ("../escape.exe", b"must-never-be-written"),
            (mindgrab.WINDOWS_BINARY_MEMBER, binary_bytes),
        ]
    )
    spec = _synthetic_windows_spec(archive_bytes, binary_bytes)
    archive_path = root / spec.archive_name
    archive_path.write_bytes(archive_bytes)

    extracted = mindgrab._runtime(archive_path, scratch, spec=spec)
    assert extracted == scratch / "brainchop-mindgrab.exe"
    assert extracted.read_bytes() == binary_bytes
    assert [p.name for p in scratch.iterdir()] == ["brainchop-mindgrab.exe"]
    assert not (root / "escape.exe").exists()

    # Tampered archive is rejected BEFORE zipfile.ZipFile is invoked.
    tampered = root / "tampered.zip"
    tampered.write_bytes(b"X" * spec.archive_size)
    monkeypatch.setattr(zipfile, "ZipFile", lambda *a, **k: pytest.fail("parsed unverified zip"))
    with pytest.raises(ValueError, match="fingerprint"):
        mindgrab._runtime(tampered, scratch, spec=spec)

    wrong_size = root / "short.zip"
    wrong_size.write_bytes(b"short")
    with pytest.raises(ValueError, match="wrong size"):
        mindgrab._runtime(wrong_size, scratch, spec=spec)


def test_zip_runtime_rejects_malformed_encrypted_symlink_aliased_or_mismatched_members():
    binary_bytes = b"MZ" + b"payload" * 10
    good_zip = _build_zip([(mindgrab.WINDOWS_BINARY_MEMBER, binary_bytes)])
    good_spec = _synthetic_windows_spec(good_zip, binary_bytes)

    # Missing target member.
    missing_zip = _build_zip([("brainchop-1.1.3-windows-x86_64/other.exe", binary_bytes)])
    with pytest.raises(ValueError, match="invalid"):
        mindgrab._extract_binary_bytes(
            missing_zip, _synthetic_windows_spec(missing_zip, binary_bytes)
        )

    # Case-aliased duplicate member.
    aliased_zip = _build_zip(
        [
            (mindgrab.WINDOWS_BINARY_MEMBER, binary_bytes),
            ("brainchop-1.1.3-windows-x86_64/BrainChop-MindGrab.EXE", binary_bytes),
        ]
    )
    with pytest.raises(ValueError, match="invalid"):
        mindgrab._extract_binary_bytes(
            aliased_zip, _synthetic_windows_spec(aliased_zip, binary_bytes)
        )

    # Symlink external_attr entry.
    symlink_info = zipfile.ZipInfo(mindgrab.WINDOWS_BINARY_MEMBER)
    symlink_info.external_attr = (stat.S_IFLNK | 0o777) << 16
    symlink_zip = _build_zip([(symlink_info, binary_bytes)])
    with pytest.raises(ValueError, match="invalid"):
        mindgrab._extract_binary_bytes(
            symlink_zip, _synthetic_windows_spec(symlink_zip, binary_bytes)
        )

    # Encrypted entry flag (ZipFile.writestr clears flag_bits, so patch bit 0 directly).
    encrypted_raw = bytearray(_build_zip([(mindgrab.WINDOWS_BINARY_MEMBER, binary_bytes)]))
    lh = encrypted_raw.find(b"PK\x03\x04")
    cd = encrypted_raw.find(b"PK\x01\x02")
    assert lh >= 0 and cd >= 0
    encrypted_raw[lh + 6 : lh + 8] = struct.pack("<H", 0x1)
    encrypted_raw[cd + 8 : cd + 10] = struct.pack("<H", 0x1)
    encrypted_zip = bytes(encrypted_raw)
    with pytest.raises(ValueError, match="invalid"):
        mindgrab._extract_binary_bytes(
            encrypted_zip, _synthetic_windows_spec(encrypted_zip, binary_bytes)
        )

    # Wrong binary SHA-256.
    bad_hash_spec = mindgrab.RuntimeSpec(**{**good_spec.__dict__, "binary_sha256": "0" * 64})
    with pytest.raises(ValueError, match="fingerprint"):
        mindgrab._extract_binary_bytes(good_zip, bad_hash_spec)

    # Wrong binary size.
    bad_size_spec = mindgrab.RuntimeSpec(
        **{**good_spec.__dict__, "binary_size": len(binary_bytes) + 1}
    )
    with pytest.raises(ValueError, match="invalid"):
        mindgrab._extract_binary_bytes(good_zip, bad_size_spec)


def test_windows_predict_subprocess_isolation_job_limits_and_error_paths(tmp_path, monkeypatch):
    root = tmp_path.resolve()
    exe = root / "brainchop-mindgrab.exe"
    exe_bytes = b"MZ-synthetic-binary"
    exe.write_bytes(exe_bytes)
    exe_sha = hashlib.sha256(exe_bytes).hexdigest()

    monkeypatch.setenv("SYSTEMROOT", r"C:\Windows")
    monkeypatch.setenv("PYTHONPATH", "untrusted")
    monkeypatch.setenv("CUDA_HOME", r"C:\cuda")
    monkeypatch.setenv("LD_PRELOAD", "bad.dll")

    env = mindgrab._windows_env(root)
    assert env["SystemRoot"] == r"C:\Windows"
    assert env["WINDIR"] == r"C:\Windows"
    assert env["SystemDrive"] == "C:"
    assert env["PATH"] == r"C:\Windows\System32"
    assert env["LC_ALL"] == "C"
    assert env["CUDA_VISIBLE_DEVICES"] == ""
    assert all(
        env[k] == str(root)
        for k in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR")
    )
    for forbidden in ("PYTHONPATH", "CUDA_HOME", "LD_PRELOAD"):
        assert forbidden not in env

    # Provide a synthetic windows_files module so this runs identically on Mac and Windows.
    verified = []

    class _FakeDir:
        def __init__(self, path):
            self.fd = path

        def verify(self):
            verified.append(self.fd)

    @contextlib.contextmanager
    def _fake_directory(path, **_kw):
        yield _FakeDir(path)

    def _fake_open_regular(parent, name, **_kw):
        return os.open(Path(parent) / name, os.O_RDONLY)

    fake_wf = types.SimpleNamespace(directory=_fake_directory, open_regular=_fake_open_regular)
    monkeypatch.setitem(sys.modules, "loci_engine.windows_files", fake_wf)

    job_kwargs = []
    monkeypatch.setattr(
        remote_compute_windows, "WindowsProcessJob", lambda **kw: job_kwargs.append(kw) or kw
    )

    recorded = []
    outcome: dict[str, object] = {"result": (0, b"", b"")}

    def fake_run(argv, **kwargs):
        recorded.append((argv, kwargs))
        kwargs["job_factory"]()
        if kwargs["transfer_check"] is not None:
            kwargs["transfer_check"]()
        action = outcome["result"]
        if isinstance(action, BaseException):
            raise action
        return action

    monkeypatch.setattr(remote_compute_windows, "run_windows_subprocess", fake_run)

    command = [
        str(exe),
        "-cpu",
        "2",
        "--no-turbo",
        "--mask",
        str(root / "prediction.nii.gz"),
        "-o",
        str(root / "upstream-stripped.nii.gz"),
        str(root / "input.nii"),
    ]

    mindgrab._run_windows_predict(exe, root, command, expected_sha256=exe_sha)
    assert len(recorded) == 1
    argv, kwargs = recorded[0]
    assert argv == command
    assert "-cpu" in argv and "--no-turbo" in argv and "cuda" not in " ".join(argv).lower()
    assert kwargs["cwd"] == root
    assert kwargs["popen_factory"] is runtime_windows._spawn_external
    assert kwargs["timeout_seconds"] == 600
    assert kwargs["output_limit"] == 1024 * 1024
    assert job_kwargs[-1] == {"cpu_seconds": 1200, "memory_bytes": 8 << 30}
    assert verified == [root]

    # On-disk hash drift aborts before spawning.
    with pytest.raises(ValueError, match="changed before inference"):
        mindgrab._run_windows_predict(exe, root, command, expected_sha256="f" * 64)
    assert len(recorded) == 1

    # Timeout -> ten-minute CPU limit ValueError.
    outcome["result"] = subprocess.TimeoutExpired(command, 600)
    with pytest.raises(ValueError, match="ten-minute CPU limit"):
        mindgrab._run_windows_predict(exe, root, command, expected_sha256=exe_sha)

    # Diagnostic output cap exceeded -> ValueError.
    outcome["result"] = remote_compute_windows.OutputLimitExceededError("too noisy")
    with pytest.raises(ValueError, match="diagnostic output limit"):
        mindgrab._run_windows_predict(exe, root, command, expected_sha256=exe_sha)

    # Cancellation raises InterruptedError and is NOT swallowed by OSError handler.
    outcome["result"] = (0, b"", b"")

    def cancel():
        raise InterruptedError("cancelled")

    with pytest.raises(InterruptedError, match="cancelled"):
        mindgrab._run_windows_predict(exe, root, command, check=cancel, expected_sha256=exe_sha)

    # Non-zero exit -> inference failure ValueError.
    outcome["result"] = (1, b"", b"err")
    with pytest.raises(ValueError, match="could not complete inference"):
        mindgrab._run_windows_predict(exe, root, command, expected_sha256=exe_sha)

    # OSError -> could not start ValueError.
    outcome["result"] = OSError("spawn failed")
    with pytest.raises(ValueError, match="could not start"):
        mindgrab._run_windows_predict(exe, root, command, expected_sha256=exe_sha)


def test_windows_provenance_and_preview_receipt_bound_to_windows_identity(tmp_path, monkeypatch):
    pytest.importorskip("SimpleITK")
    from loci_engine.research_jobs import submit_job
    from loci_engine.workbench import Workbench

    root = tmp_path.resolve()
    array = np.arange(-48, 48, dtype="int16").reshape((4, 4, 6))
    affine = ((0, -1, 0, 12), (2, 0, 0, 22), (0, 0, 3, -6), (0, 0, 0, 1))
    original = root / "exam.nii.gz"
    export_medical(original, array, Geometry("ZYX", affine, "mm", "LPS"))
    project = ResearchProject.create(root / "MRI.loci-study", "Windows identity check")
    source = project.register_medical_source(original)

    monkeypatch.setattr(mindgrab, "_host", lambda: mindgrab.WINDOWS_RUNTIME)
    monkeypatch.setattr(
        mindgrab, "_runtime", lambda archive, scratch: scratch / "brainchop-mindgrab.exe"
    )

    def fake_predict(_executable, scratch, image, *, check=None):
        if check:
            check()
        vol = read_medical(image)
        mask = (vol.array % 5 == 0).astype("uint8")
        out = scratch / "test-mask.nii.gz"
        export_medical(out, mask, vol.geometry, labels=True)
        return out

    monkeypatch.setattr(mindgrab, "_predict", fake_predict)

    destination = root / "exported"
    receipt = dispatch_research(
        "research_mindgrab_extract",
        {
            "project": str(project.root),
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "runtime_archive": str(root / mindgrab.WINDOWS_ARCHIVE_NAME),
            "destination": str(destination),
        },
    )
    assert set(receipt) == {
        "model",
        "version",
        "source_id",
        "source_sha256",
        "mask_sha256",
        "stripped_sha256",
        "brain_voxels",
        "voxel_count",
        "volume_mm3",
        "shape_zyx",
    }
    provenance = json.loads((destination / "provenance.json").read_text(encoding="utf-8"))
    assert provenance["runtime"]["platform"] == "windows-x86_64"
    assert provenance["runtime"]["archive_sha256"] == mindgrab.WINDOWS_ARCHIVE_SHA256
    assert provenance["runtime"]["executable_sha256"] == mindgrab.WINDOWS_BINARY_SHA256
    assert provenance["runtime"]["member"] == mindgrab.WINDOWS_BINARY_MEMBER
    assert mindgrab.validate_runtime_identity(provenance["runtime"]) == mindgrab.WINDOWS_RUNTIME

    # Preview receipt is also bound to WINDOWS_RUNTIME.
    workbench = Workbench(project)
    req = {
        "project_id": project.meta["project_id"],
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "confirmed_structural_head_mri": True,
    }
    job = submit_job(workbench, req, "preview", "mindgrab_preview")
    preview_out = dispatch_research(
        "research_volume_model_preview",
        {
            "project": str(project.root),
            "job_id": job["id"],
            "asset": str(root / mindgrab.WINDOWS_ARCHIVE_NAME),
        },
    )
    assert preview_out["job"]["state"] == "succeeded"
    assert preview_out["receipt"]["platform"] == "windows-x86_64"
    assert preview_out["receipt"]["archive_sha256"] == mindgrab.WINDOWS_ARCHIVE_SHA256
    assert preview_out["receipt"]["executable_sha256"] == mindgrab.WINDOWS_BINARY_SHA256


def test_publish_windows_detects_parent_swap_before_rename(tmp_path, monkeypatch):
    from loci_engine import research_data_export

    root = tmp_path.resolve()
    outputs = root / "outputs"
    outputs.mkdir()
    payload = b"hello"
    (outputs / "a.txt").write_bytes(payload)
    records = {"a.txt": {"sha256": hashlib.sha256(payload).hexdigest(), "size_bytes": len(payload)}}
    other = root / "other"
    other.mkdir()

    events: list[str] = []

    class _FakeBundle:
        def __init__(self, parent_fd):
            self.parent = parent_fd

    class _FakeStage:
        def __init__(self, parent_fd):
            self.files = _FakeBundle(parent_fd)

        def create(self, name):
            events.append(f"create:{name}")
            return os.open(root / f"staged-{name}", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)

        def flush(self):
            events.append("flush")

        def publish(self, recs, _rename, _check):
            events.append("publish")

    @contextlib.contextmanager
    def directory_fd(path):
        if os.name == "nt":
            from loci_engine.windows_files import directory

            with directory(path) as folder:
                yield folder.fd
        else:
            fd = os.open(path, os.O_RDONLY)
            try:
                yield fd
            finally:
                os.close(fd)

    # Parent mismatch must abort before writing or publishing.
    with directory_fd(root) as expected_fd, directory_fd(other) as swapped_fd:
        expected_stat = os.fstat(expected_fd)

        @contextlib.contextmanager
        def fake_stage(_target, _prefix):
            yield _FakeStage(swapped_fd)

        monkeypatch.setattr(research_data_export, "_package_stage", fake_stage)
        with pytest.raises(ValueError, match="destination changed"):
            mindgrab._publish_windows(root / "dest", expected_stat, outputs, records, lambda: None)
        assert events == []

        # Matching parent completes create -> flush -> verify -> verify_source -> publish.
        @contextlib.contextmanager
        def matching_stage(_target, _prefix):
            yield _FakeStage(expected_fd)

        monkeypatch.setattr(research_data_export, "_package_stage", matching_stage)
        monkeypatch.setattr(mindgrab, "_verify_files", lambda _f, _r: events.append("verify"))
        mindgrab._publish_windows(
            root / "dest",
            expected_stat,
            outputs,
            records,
            lambda: events.append("verify_source"),
        )
        assert events == ["create:a.txt", "flush", "verify", "verify_source", "publish"]


@windows
def test_native_windows_host_accepts_x86_64_v3():
    assert mindgrab._host() == mindgrab.WINDOWS_RUNTIME


@windows
def test_native_windows_runtime_staging_and_ntfs_guards(tmp_path):
    from loci_engine.windows_files import check_confidential, directory, open_regular

    root = tmp_path.resolve()
    scratch = root / "scratch"
    scratch.mkdir()
    binary_bytes = b"MZ" + b"windows-ntfs-staged-binary" * 32
    archive_bytes = _build_zip(
        [
            ("brainchop-1.1.3-windows-x86_64/build.json", b'{"platform":"windows-x86_64"}'),
            (mindgrab.WINDOWS_BINARY_MEMBER, binary_bytes),
        ]
    )
    spec = _synthetic_windows_spec(archive_bytes, binary_bytes)
    real_dir = root / "real"
    real_dir.mkdir()
    archive = real_dir / spec.archive_name
    archive.write_bytes(archive_bytes)

    extracted = mindgrab._runtime(archive, scratch, spec=spec)
    assert extracted == scratch / "brainchop-mindgrab.exe"
    assert extracted.read_bytes() == binary_bytes
    assert [p.name for p in scratch.iterdir()] == ["brainchop-mindgrab.exe"]
    with directory(scratch) as folder:
        fd = open_regular(folder.fd, "brainchop-mindgrab.exe")
        try:
            check_confidential(fd)
        finally:
            os.close(fd)

    # Hard-linked archive is rejected by windows_files.open_path.
    hardlinked = real_dir / "hardlinked.zip"
    hardlinked.hardlink_to(archive)
    with pytest.raises(ValueError, match="links"):
        mindgrab._runtime(hardlinked, scratch, spec=spec)

    # Archive accessed via an NTFS directory junction is rejected.
    junction = root / "junction"
    subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(junction), str(real_dir)], check=True)
    try:
        with pytest.raises((ValueError, OSError)):
            mindgrab._runtime(junction / spec.archive_name, scratch, spec=spec)
    finally:
        junction.rmdir()


@windows
def test_native_windows_job_tree_cancellation_and_timeout(tmp_path):
    root = tmp_path.resolve()
    python_exe = Path(sys.executable).resolve(strict=True)
    python_sha = hashlib.sha256(python_exe.read_bytes()).hexdigest()

    # Wrong expected hash fails closed before launch.
    marker = root / "must-not-exist"
    with pytest.raises(ValueError, match="changed before inference"):
        mindgrab._run_windows_predict(
            python_exe,
            root,
            [
                str(python_exe),
                "-c",
                f"from pathlib import Path; Path({str(marker)!r}).write_text('x')",
            ],
            expected_sha256="0" * 64,
        )
    assert not marker.exists()

    # Cancellation via check() terminates both parent and grandchild via Windows Job Object.
    pid_file = root / "grandchild.pid"
    spawn_script = (
        "import subprocess, sys, time; from pathlib import Path; "
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); "
        f"Path({str(pid_file)!r}).write_text(str(child.pid), encoding='ascii'); "
        "time.sleep(60)"
    )

    def cancel_when_child_ready():
        if pid_file.exists():
            raise InterruptedError("user cancelled MindGrab")

    with pytest.raises(InterruptedError, match="user cancelled"):
        mindgrab._run_windows_predict(
            python_exe,
            root,
            [str(python_exe), "-c", spawn_script],
            check=cancel_when_child_ready,
            expected_sha256=python_sha,
            timeout_seconds=15,
        )

    grandchild_pid = int(pid_file.read_text(encoding="ascii").strip())
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline and process_alive(grandchild_pid):
        time.sleep(0.05)
    assert not process_alive(grandchild_pid)

    # Timeout terminates the job tree and maps to the ten-minute CPU limit error.
    with pytest.raises(ValueError, match="ten-minute CPU limit"):
        mindgrab._run_windows_predict(
            python_exe,
            root,
            [str(python_exe), "-c", "import time; time.sleep(30)"],
            expected_sha256=python_sha,
            timeout_seconds=0.5,
        )


@windows
def test_native_windows_extract_unicode_junction_reserved_hardlink_and_reopen(
    tmp_path, monkeypatch
):
    pytest.importorskip("SimpleITK")
    root = (tmp_path / "µm head 01").resolve()
    root.mkdir()
    array = np.arange(-48, 48, dtype="int16").reshape((4, 4, 6))
    affine = ((0, -1, 0, 12), (2, 0, 0, 22), (0, 0, 3, -6), (0, 0, 0, 1))
    original = root / "exam.nii.gz"
    export_medical(original, array, Geometry("ZYX", affine, "mm", "LPS"))
    project = ResearchProject.create(root / "MRI.loci-study", "Native Windows NTFS MindGrab")
    source = project.register_medical_source(original)

    monkeypatch.setattr(
        mindgrab, "_runtime", lambda archive, scratch: scratch / "brainchop-mindgrab.exe"
    )

    def fake_predict(_executable, scratch, image):
        vol = read_medical(image)
        mask = (vol.array % 5 == 0).astype("uint8")
        out = scratch / "prediction.nii.gz"
        export_medical(out, mask, vol.geometry, labels=True)
        return out

    monkeypatch.setattr(mindgrab, "_predict", fake_predict)

    destination = root / "brain output µ"
    base_params = {
        "project": str(project.root),
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "runtime_archive": str(root / mindgrab.WINDOWS_ARCHIVE_NAME),
        "destination": str(destination),
    }

    result = dispatch_research("research_mindgrab_extract", base_params)
    provenance = json.loads((destination / "provenance.json").read_text(encoding="utf-8"))
    assert mindgrab.validate_runtime_identity(provenance["runtime"]) == mindgrab.WINDOWS_RUNTIME
    assert not list(root.glob(".loci-mindgrab-*"))

    # Cold reopen and readback of both exported NIfTIs.
    reopened = ResearchProject(project.root)
    for name in (mindgrab.MASK_NAME, mindgrab.STRIPPED_NAME):
        exported = destination / name
        reg = reopened.register_medical_source(exported)
        vol = read_medical(exported, expected_identity="sha256:" + reg["sha256"])
        assert vol.array.shape == (4, 4, 6)
        mask = array % 5 == 0
        expected = mask.astype("uint8") if name == mindgrab.MASK_NAME else np.where(mask, array, 0)
        np.testing.assert_array_equal(vol.array, expected)
        np.testing.assert_allclose(vol.geometry.affine, affine, atol=1e-5)
    assert result["brain_voxels"] == int(np.count_nonzero(array % 5 == 0))

    # Reserved Windows destination names rejected.
    for reserved in ("CON", "AUX"):
        with pytest.raises(ValueError):
            dispatch_research(
                "research_mindgrab_extract",
                {**base_params, "destination": str(root / reserved)},
            )

    # Destination parent via NTFS junction rejected.
    target_parent = root / "real-parent"
    target_parent.mkdir()
    junction = root / "junction-parent"
    subprocess.run(
        ["cmd", "/d", "/c", "mklink", "/J", str(junction), str(target_parent)], check=True
    )
    try:
        with pytest.raises(ValueError):
            dispatch_research(
                "research_mindgrab_extract",
                {**base_params, "destination": str(junction / "out")},
            )
    finally:
        junction.rmdir()

    # Hard-linked registered MRI rejected on Windows NTFS.
    alias = root / "alias.nii.gz"
    alias.hardlink_to(original)
    try:
        with pytest.raises(ValueError):
            dispatch_research(
                "research_mindgrab_extract",
                {**base_params, "destination": str(root / "after-hardlink")},
            )
    finally:
        alias.unlink()
