import errno
import hashlib
import io
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from loci_engine import runtime_provision as common
from loci_engine import runtime_provision_assets as assets
from loci_engine.research_rpc import dispatch_research
from loci_engine.spotiflow_provision import installer as spotiflow
from loci_engine.stardist_provision import installer as stardist

ID = "e" * 32


@pytest.fixture(params=[spotiflow, stardist], ids=["spotiflow", "stardist"])
def setup(request):
    return request.param


@pytest.fixture
def local(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    for installer in (spotiflow, stardist):
        monkeypatch.setattr(installer.backend, "supported", lambda: True)
    monkeypatch.setattr(common.shutil, "disk_usage", lambda _: SimpleNamespace(free=5 * 1024**3))
    return tmp_path


@pytest.mark.skipif(os.name == "nt", reason="POSIX runtime staging")
def test_stage_cleanup_retries_a_late_metadata_file_once(tmp_path, monkeypatch):
    original = os.rmdir
    attempts = []

    def raced(path, *args, **kwargs):
        if Path(path) == stage:
            attempts.append(path)
            if len(attempts) == 1:
                (stage / ".DS_Store").touch()
                raise OSError(errno.ENOTEMPTY, "Directory not empty")
        return original(path, *args, **kwargs)

    with common._install_stage(tmp_path) as stage:
        monkeypatch.setattr(os, "rmdir", raced)
    assert not stage.exists()
    assert len(attempts) == 2


@pytest.mark.skipif(os.name == "nt", reason="POSIX runtime staging")
def test_stage_cleanup_does_not_retry_on_replacement(tmp_path, monkeypatch):
    original = os.rmdir

    def replaced(path, *args, **kwargs):
        if Path(path) != stage:
            return original(path, *args, **kwargs)
        stage.rename(tmp_path / "original")
        stage.mkdir()
        (stage / "keep").touch()
        raise OSError(errno.ENOTEMPTY, "Directory not empty")

    with (
        pytest.raises(OSError, match="Directory not empty"),
        common._install_stage(tmp_path) as stage,
    ):
        monkeypatch.setattr(os, "rmdir", replaced)
    assert (stage / "keep").exists()


def test_exact_release_wheels_and_manual_requirements_alias():
    lock, downloads = spotiflow.manifest()
    if os.name == "nt":
        assert (lock, downloads) == common.runtime_windows.manifest("spotiflow")
        assert spotiflow.plan()["download_bytes"] == 327643356
        return
    assert len(downloads) == 94
    assert downloads[:2] == [assets.UV, assets.PYTHON]
    assert sum(a.size for a in downloads) == spotiflow.total_bytes == 288728715
    assert all(a.url.endswith(a.name) for a in downloads[2:])
    assert hashlib.sha256(lock).hexdigest() == spotiflow.lock_sha256
    repo = Path(__file__).resolve().parents[2]
    manual = repo / "scripts/optional/spotiflow-macos-arm64.txt"
    reference = manual.read_text().splitlines()[-1].removeprefix("-r ")
    assert (manual.parent / reference).read_bytes() == lock
    original = b"".join(
        line.split(b"  #")[0] + b"\n"
        for line in lock.splitlines()
        if not line.startswith(b"# Wheel size")
    )
    assert (
        hashlib.sha256(original).hexdigest()
        == "ae152819ccc8536c81e832092088870ddb351661407a34da1f27bd5562fa7065"
    )


@pytest.mark.skipif(os.name != "posix", reason="macOS download cache uses O_NOFOLLOW")
def test_cache_integrity_bounded_download_and_truncated_archive(tmp_path, monkeypatch):
    import urllib.request

    good = b"published fixture"
    asset = assets.Asset(
        "component.whl",
        len(good),
        hashlib.sha256(good).hexdigest(),
        "https://files.pythonhosted.org/fixture",
    )
    for bad in (b"broken", good + b"extra", b"T" * len(good)):
        monkeypatch.setattr(assets, "_open", lambda _, reply=bad: io.BytesIO(reply))
        with pytest.raises(ValueError):
            assets.acquire(asset, tmp_path, lambda: None, lambda _: None)
        assert not list(tmp_path.iterdir())
    monkeypatch.setattr(assets, "_open", lambda _: io.BytesIO(good))
    assets.acquire(asset, tmp_path, lambda: None, lambda _: None)
    monkeypatch.setattr(assets, "_open", lambda _: pytest.fail("network opened on cache hit"))
    assets.acquire(asset, tmp_path, lambda: None, lambda _: None)
    (tmp_path / asset.name).write_bytes(b"t" * len(good))
    with pytest.raises(ValueError, match="identity changed"):
        common._archive(tmp_path, asset)
    redirect = assets._ReleaseRedirect()
    with pytest.raises(ValueError, match="unexpected download destination"):
        redirect.redirect_request(
            urllib.request.Request(asset.url), None, 302, "", {}, "http://other.local/a"
        )


def test_cancelled_before_start_and_conflicting_installs(local, monkeypatch, setup):
    monkeypatch.setattr(assets, "_open", lambda _: pytest.fail("network not expected"))
    assert (
        dispatch_research(f"research_{setup.name}_provision_progress", {"install_id": ID})["state"]
        == "pending"
    )
    with pytest.raises(ValueError):
        dispatch_research(f"research_{setup.name}_provision", {"install_id": "../sibling"})
    assert setup.cancel(ID) == {"cancel_requested": True}
    with pytest.raises(InterruptedError):
        setup.provision(ID)
    assert setup.progress(ID)["state"] == "cancelled"
    with (
        common._lock(setup._root() / "installation.lock"),
        pytest.raises(ValueError, match="Another"),
    ):
        setup.provision("f" * 32)
    assert not list(setup._root().glob("build-*"))


def test_cancel_during_transfer_keeps_existing_registration(local, monkeypatch, setup):
    data = {
        "runtime": common.runtime_windows.local_site(setup.name, setup.backend.SITE_SHA256),
        "directory": str(local / "unavailable"),
    }
    setup.backend._publish("runtime.json", json.dumps(data).encode())
    monkeypatch.setattr(
        setup.backend,
        "validate_runtime",
        lambda *_: (_ for _ in ()).throw(ValueError("unavailable")),
    )

    def interrupt(_):
        setup.cancel(ID)
        return io.BytesIO(b"")

    monkeypatch.setattr(assets, "_open", interrupt)
    with pytest.raises(InterruptedError):
        setup.provision(ID)
    assert setup._registered() == local / "unavailable"
    assert not list((setup._root() / "downloads").iterdir())
    assert setup.progress(ID)["state"] == "cancelled"


def test_fail_closed_and_reuse_verified_existing_runtime(local, monkeypatch, setup):
    default = local / "prior-runtime"
    setup.backend._publish(
        "runtime.json",
        json.dumps(
            {
                "runtime": common.runtime_windows.local_site(setup.name, setup.backend.SITE_SHA256),
                "directory": str(default),
            }
        ).encode(),
    )

    def reject(*_):
        raise ValueError("Runtime content differs")

    monkeypatch.setattr(setup.backend, "validate_runtime", reject)
    monkeypatch.setattr(assets, "acquire", lambda *_: None)
    monkeypatch.setattr(
        common, "_unpack", lambda cache, stage, candidate, check: candidate / "python"
    )
    monkeypatch.setattr(common, "_run_uv", lambda *_: None)
    monkeypatch.setattr(common.runtime_windows, "build_site", lambda *_, on_install: on_install())
    with pytest.raises(ValueError, match="Runtime content"):
        setup.provision(ID)
    assert setup._registered() == default
    assert setup.progress(ID)["state"] == "failed"
    assert not list(setup._root().glob("build-*"))
    assert not list(setup._root().glob("stage-*"))
    monkeypatch.setattr(setup.backend, "validate_runtime", lambda env, check: check())
    monkeypatch.setattr(
        assets, "acquire", lambda *_: pytest.fail("network on verified runtime reuse")
    )
    setup.provision("a" * 32)
    assert setup.progress("a" * 32)["state"] == "succeeded"
    assert setup.cancel("a" * 32) == {"cancel_requested": False}


def test_atomic_publish_can_be_cancelled_after_full_install(local, monkeypatch, setup):
    monkeypatch.setattr(assets, "acquire", lambda *_: None)
    monkeypatch.setattr(
        common, "_unpack", lambda cache, stage, candidate, check: candidate / "python"
    )
    monkeypatch.setattr(common, "_run_uv", lambda *_: None)
    monkeypatch.setattr(common.runtime_windows, "build_site", lambda *_, on_install: on_install())
    monkeypatch.setattr(setup.backend, "validate_runtime", lambda *_: setup.cancel(ID))
    with pytest.raises(InterruptedError):
        setup.provision(ID)
    assert setup._registered() is None
    assert not list(setup._root().glob("build-*"))
    assert setup.progress(ID)["state"] == "cancelled"


def test_stardist_exact_releases_and_manual_lock():
    raw, downloads = stardist.manifest()
    if os.name == "nt":
        assert (raw, downloads) == common.runtime_windows.manifest("stardist")
        assert stardist.plan()["download_bytes"] == 602978828
        return
    assert len(downloads) == 59
    assert downloads[:2] == [assets.UV, assets.PYTHON]
    assert sum(asset.size for asset in downloads) == stardist.total_bytes == 432214228
    assert hashlib.sha256(raw).hexdigest() == stardist.lock_sha256
    repo = Path(__file__).resolve().parents[2]
    manual = repo / "scripts/optional/tapenade-macos-arm64.txt"
    alias = manual.read_text().splitlines()[-1].removeprefix("-r ")
    assert (manual.parent / alias).read_bytes() == raw
    assert all(a.url.endswith(a.name) for a in downloads[2:])


def test_same_operation_id_has_independent_state_and_registrations(local):
    assert stardist.cancel(ID) == {"cancel_requested": True}
    assert spotiflow.progress(ID)["state"] == "pending"
    assert stardist.progress(ID)["state"] == "cancelled"
    assert stardist.backend._store() != spotiflow.backend._store()


def test_plan_and_rpc_reject_paths_and_unsupported_platform(tmp_path, monkeypatch, setup):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "untouched"))
    monkeypatch.setattr(setup.backend, "supported", lambda: False)
    prefix = f"research_{setup.name}_provision"
    plan = dispatch_research(prefix + "_plan", {})
    assert plan["model_id"] == setup.backend.MODEL_ID
    assert not plan["platform_supported"] and plan["download_bytes"] == setup.total_bytes
    assert plan["required_free_bytes"] == setup.required_free_bytes and plan["available_bytes"] > 0
    for method, params in [
        (prefix, {"install_id": ID}),
        (prefix + "_cancel", {"install_id": ID}),
        (prefix + "_plan", {"path": "/no"}),
        (prefix, {"url": "https://x"}),
        (prefix + "_progress", {"install_id": "../bad"}),
    ]:
        with pytest.raises(ValueError):
            dispatch_research(method, params)
    assert not (tmp_path / "untouched").exists()


def test_combined_budget_refuses_concurrent_different_profiles(local, setup):
    other = spotiflow if setup is stardist else stardist
    root = setup._root(create=True)
    with (
        common._lock(root.parent / ".runtime-provision.lock"),
        pytest.raises(ValueError, match="Another runtime installation"),
    ):
        other.provision(ID)
    assert not (other._root() / "downloads").exists()


def test_insufficient_space_fails_before_network(local, setup, monkeypatch):
    monkeypatch.setattr(common.shutil, "disk_usage", lambda _: SimpleNamespace(free=0))
    monkeypatch.setattr(assets, "acquire", lambda *_: pytest.fail("download without free space"))
    with pytest.raises(ValueError, match="available local storage"):
        setup.provision(ID)
    assert setup.progress(ID)["state"] == "failed"
    assert not (setup._root() / "downloads").exists()


@pytest.mark.skipif(os.name != "posix", reason="Apple silicon worker uses POSIX file leases")
def test_offline_child_inherits_both_installation_leases(tmp_path):
    (tmp_path / "uv").symlink_to(sys.executable)
    program = (
        "import os, sys\n"
        "assert os.environ['UV_OFFLINE'] == '1' and os.environ['UV_PYTHON_DOWNLOADS'] == 'never'\n"
        "for fd in sys.argv[1:]: os.write(int(fd), b'held')\n"
    )
    shared, profile = tmp_path / "shared.lock", tmp_path / "profile.lock"
    with common._lock(shared) as shared_fd, common._lock(profile) as profile_fd:
        leases = (shared_fd, profile_fd)
        common._run_uv(tmp_path, ["-I", "-S", "-c", program, *leases], lambda: None, leases)
    assert shared.read_bytes() == profile.read_bytes() == b"held"
