"""Offline verification for the opt-in x64 runtime builder."""

import os
from pathlib import Path

import pytest

from loci_engine import runtime_windows as runtime
from loci_engine.runtime_windows_archives import site_digest


@pytest.mark.parametrize("name", ["stardist", "spotiflow", "plantseg", "cuda"])
def test_windows_offline_inventory(name, tmp_path):
    raw, packages = runtime.manifest(name)
    profile = runtime.PROFILES[name]
    assert len(packages) == profile.wheel_count + 2
    assert sum(a.size for a in packages) == profile.total_bytes
    assert raw.count(b"--hash=sha256:") == profile.wheel_count
    assert all(a.name.endswith(".whl") for a in packages[2:])
    path = tmp_path / "β with spaces"
    args = runtime._install_args(path, tmp_path, tmp_path / "lock")
    assert args[0] == str(path / "uv.exe")
    assert args[args.index("--python") + 1] == str(path / "python" / "python.exe")
    assert args[args.index("--target") + 1] == str(path / "site")
    assert set(
        (
            "--no-config",
            "--no-python-downloads",
            "--no-cache",
            "--offline",
            "--no-index",
            "--no-deps",
            "--only-binary",
            "--require-hashes",
        )
    ) <= set(args)


def test_site_identity_independent_of_installer_records_and_order(tmp_path):
    roots = (tmp_path / "first", tmp_path / "other β")
    for root in roots:
        module = root / "mod"
        dist = root / "mod.dist-info"
        for folder in (module, dist) if root == roots[0] else (dist, module):
            folder.mkdir(parents=True)
        (dist / "RECORD").write_bytes(str(root).encode())
        (dist / "METADATA").write_bytes(b"Name: mod")
        (module / "lib.dll").write_bytes(b"native")
        (module / "RECORD").write_bytes(b"read by model")
    digest = site_digest(roots[0])
    assert digest == site_digest(roots[1])
    for file in (dist / "METADATA", module / "lib.dll", module / "RECORD"):
        prior = file.read_bytes()
        file.write_bytes(b"changed")
        assert digest != site_digest(roots[1])
        file.write_bytes(prior)
    os.link(module / "lib.dll", tmp_path / "alias")
    with pytest.raises(ValueError):
        site_digest(roots[1])


def test_site_inspection_cancellable_and_rejects_unsafe_names(tmp_path):
    def stop():
        raise InterruptedError

    (tmp_path / "model.dll").write_bytes(b"a")
    with pytest.raises(InterruptedError):
        site_digest(tmp_path, stop)
    if os.name != "nt":
        (tmp_path / "symlink").symlink_to(tmp_path / "model.dll")
        with pytest.raises(ValueError):
            site_digest(tmp_path)


def test_runtime_child_isolation(tmp_path, monkeypatch):
    system = tmp_path / "Windows"
    monkeypatch.setenv("SYSTEMROOT", str(system))
    monkeypatch.setenv("PYTHONPATH", "outside")
    monkeypatch.setenv("UV_NATIVE_TLS", "1")
    env = runtime._environment(tmp_path)
    assert "PYTHONPATH" not in env and "UV_NATIVE_TLS" not in env
    assert Path(env["PATH"]) == system / "System32"
    assert all(Path(env[k]) == tmp_path for k in ("HOME", "LOCALAPPDATA", "TEMP", "APPDATA"))


def test_verified_windows_identity_survives_host_change_but_not_mixed_pins():
    from loci_engine import plantseg_decoder_runtime as plantseg
    from loci_engine import spotiflow_inference as spots
    from loci_engine import tapenade_runtime as shared

    assert runtime.SITE_DIGESTS.keys() == runtime.PROFILES.keys()
    assert len(set(runtime.SITE_DIGESTS.values())) == len(runtime.PROFILES)
    for digest in runtime.SITE_DIGESTS.values():
        assert len(bytes.fromhex(digest)) == 32
    base = runtime.archives.BASE_SHA256
    windows = plantseg._distribution_identity(base)
    assert windows["platform"] == "Windows-x64"
    assert windows["wheel_lock_sha256"] == runtime.PROFILES["plantseg"].lock_sha256
    assert windows["runtime_files_sha256"] == runtime.SITE_DIGESTS["plantseg"]
    assert windows["python_sha256"] == runtime.archives.PYTHON_SHA256
    plantseg.validate_runtime_distribution(windows)
    mac = plantseg._distribution_identity(shared.BASE_SHA256)
    historical = {**mac, "worker_sha256": plantseg.ORIGINAL_WORKER_SHA256}
    plantseg.validate_runtime_distribution(mac)
    plantseg.validate_runtime_distribution(historical)
    for key, value in historical.items():
        if windows[key] == value:
            continue
        with pytest.raises(ValueError, match="identity"):
            plantseg.validate_runtime_distribution({**windows, key: value})
    receipt = spots._identity(base)
    assert receipt["runtime_platform"] == runtime.PLATFORM
    assert receipt["runtime_files_sha256"] == runtime.SITE_DIGESTS["spotiflow"]
    assert spots._identity(shared.BASE_SHA256)["runtime_platform"] == "macOS-arm64"


def test_fixed_external_worker_environment_guard_and_job(monkeypatch, tmp_path):
    from loci_engine import remote_compute_windows as transport

    monkeypatch.setenv("SYSTEMROOT", str(tmp_path / "Windows"))
    monkeypatch.setenv("PYTHONHOME", str(tmp_path / "untrusted"))
    calls = []
    monkeypatch.setattr(transport, "WindowsProcessJob", lambda **kw: kw)

    def run(argv, **kwargs):
        calls.append(kwargs)
        assert argv == ["cpu.exe", "-X", "utf8", "-I", "-B", "-S", "-c", "pass"]
        assert kwargs["cwd"] == tmp_path
        env = kwargs["environ"]
        assert "PYTHONHOME" not in env
        assert env["OMP_NUM_THREADS"] == "1"
        assert env["PATH"] != "outside"
        assert kwargs["job_factory"]() == {"cpu_seconds": 120, "memory_bytes": 8 << 30}
        assert kwargs["popen_factory"] is runtime._spawn_external
        kwargs["transfer_check"]()
        return 0, b"", b""

    monkeypatch.setattr(transport, "run_windows_subprocess", run)

    def execute(check):
        runtime.execute(
            ["cpu.exe", "-I", "-B", "-S", "-c", "pass"],
            tmp_path,
            {"OMP_NUM_THREADS": "1", "PATH": "outside"},
            check,
            150,
            "PlantSeg",
            cpu_seconds=120,
        )

    execute(lambda: None)
    with pytest.raises(InterruptedError):
        execute(lambda: True)
    assert len(calls) == 2
    with pytest.raises(InterruptedError):
        runtime._poller(lambda: True)()


@pytest.mark.parametrize("name", ["stardist", "cuda"])
def test_wrong_site_never_authorizes_execution(tmp_path, monkeypatch, name):
    observed = "2" * 64

    def inspect(path, check, *, cuda):
        assert path == tmp_path and check is None
        assert cuda is (name == "cuda")
        return observed

    monkeypatch.setattr(runtime, "supported", lambda: True)
    monkeypatch.setattr(runtime, "local_site", lambda *_: "1" * 64)
    monkeypatch.setattr(runtime, "inspect_environment", inspect)
    with pytest.raises(ValueError, match="exact verified"):
        runtime.validate(name, tmp_path)
    observed = "1" * 64
    assert runtime.validate(name, tmp_path) == (
        tmp_path / "python" / "python.exe",
        tmp_path / "site",
        runtime.archives.BASE_SHA256,
    )
