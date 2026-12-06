import hashlib
import io
import json
import os
from pathlib import Path

import pytest

from loci_engine import spotiflow_provision as setup
from loci_engine import spotiflow_provision_assets as assets
from loci_engine.research_rpc import dispatch_research

ID = "e" * 32


@pytest.fixture
def local(tmp_path, monkeypatch):
    if os.name != "posix":
        pytest.skip("Spotiflow installation uses a POSIX process and file lease")
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    monkeypatch.setattr(setup.backend, "supported", lambda: True)
    monkeypatch.setattr(setup, "plan", lambda: {"available_bytes": setup.REQUIRED_FREE})
    return tmp_path


def test_exact_release_wheels_and_manual_requirements_alias():
    lock, downloads = assets.manifest()
    assert len(downloads) == 94
    assert downloads[:2] == [assets.UV, assets.PYTHON]
    assert sum(a.size for a in downloads) == setup.TOTAL_BYTES == 288728715
    assert all(a.url.endswith(a.name) for a in downloads[2:])
    assert hashlib.sha256(lock).hexdigest() == assets.LOCK_SHA256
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
        setup._archive(tmp_path, asset)
    redirect = assets._ReleaseRedirect()
    with pytest.raises(ValueError, match="unexpected download destination"):
        redirect.redirect_request(
            urllib.request.Request(asset.url), None, 302, "", {}, "http://other.local/a"
        )


def test_cancelled_before_start_and_conflicting_installs(local, monkeypatch):
    monkeypatch.setattr(assets, "_open", lambda _: pytest.fail("network not expected"))
    assert (
        dispatch_research("research_spotiflow_provision_progress", {"install_id": ID})["state"]
        == "pending"
    )
    with pytest.raises(ValueError):
        dispatch_research("research_spotiflow_provision", {"install_id": "../sibling"})
    assert setup.cancel(ID) == {"cancel_requested": True}
    with pytest.raises(InterruptedError):
        setup.provision(ID)
    assert setup.progress(ID)["state"] == "cancelled"
    with (
        setup._lock(setup._root() / "installation.lock"),
        pytest.raises(ValueError, match="Another"),
    ):
        setup.provision("f" * 32)
    assert not list(setup._root().glob("build-*"))


def test_cancel_during_transfer_keeps_existing_registration(local, monkeypatch):
    data = {"runtime": setup.backend.SITE_SHA256, "directory": str(local / "unavailable")}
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


def test_fail_closed_and_reuse_verified_existing_runtime(local, monkeypatch):
    default = local / "prior-runtime"
    setup.backend._publish(
        "runtime.json",
        json.dumps({"runtime": setup.backend.SITE_SHA256, "directory": str(default)}).encode(),
    )

    def reject(*_):
        raise ValueError("Runtime content differs")

    monkeypatch.setattr(setup.backend, "validate_runtime", reject)
    monkeypatch.setattr(assets, "acquire", lambda *_: None)
    monkeypatch.setattr(
        setup, "_unpack", lambda cache, stage, candidate, check: candidate / "python"
    )
    monkeypatch.setattr(setup, "_run_uv", lambda *_: None)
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


def test_atomic_publish_can_be_cancelled_after_full_install(local, monkeypatch):
    monkeypatch.setattr(assets, "acquire", lambda *_: None)
    monkeypatch.setattr(
        setup, "_unpack", lambda cache, stage, candidate, check: candidate / "python"
    )
    monkeypatch.setattr(setup, "_run_uv", lambda *_: None)
    monkeypatch.setattr(setup.backend, "validate_runtime", lambda *_: setup.cancel(ID))
    with pytest.raises(InterruptedError):
        setup.provision(ID)
    assert setup._registered() is None
    assert not list(setup._root().glob("build-*"))
    assert setup.progress(ID)["state"] == "cancelled"
