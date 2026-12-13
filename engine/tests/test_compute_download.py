"""A matched catalog is local metadata. Approval covers precisely one digest."""

import hashlib
import io
import json
import os
import sys
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from test_compute_provision import Session

from loci_engine import compute_bundle as bundle
from loci_engine import compute_download as download
from loci_engine import compute_targets as targets

PLATFORM = dict(python="3.13", glibc="2.34", profile="core")
DEPNAME = "fixture-1-py3-none-any.whl"
URL = "https://files.pythonhosted.org/packages/ab/cd/" + "e" * 60 + "/" + DEPNAME


def sha(value):
    return hashlib.sha256(value).hexdigest()


def archive(entries):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as wheel:
        for name, body in entries.items():
            wheel.writestr(name, body)
    return output.getvalue()


def test_no_catalog_falls_back_to_manually_verified_folder(tmp_path, monkeypatch):
    monkeypatch.setattr(download, "_embedded", lambda: None)
    assert download.dispatch(None, "worker_offer", PLATFORM) == {"available": False}
    for op in ("worker_download", "worker_clear", "plan_downloaded"):
        with pytest.raises(ValueError, match="offline"):
            download.dispatch(None, op, PLATFORM)


@pytest.fixture
def local(tmp_path, monkeypatch):
    if sys.platform == "win32":
        pytest.skip("Guided worker downloads use POSIX app storage")
    read_bundle = bundle.read_bundle
    server = Session(tmp_path, monkeypatch)
    monkeypatch.setattr(bundle, "read_bundle", read_bundle)
    info = f"loci_engine-{bundle.ENGINE_VERSION}.dist-info/"
    engine = archive(
        {
            "loci_engine/__init__.py": "",
            "loci_engine/worker.py": "raise AssertionError('must never import')",
            info + "METADATA": f"Name: loci-engine\nVersion: {bundle.ENGINE_VERSION}\n",
            info + "WHEEL": "Tag: py3-none-any\n",
            info + "RECORD": "",
        }
    )
    dependency = archive({"fixture.py": b"x" * 1536})
    record = dict(name=DEPNAME, size=len(dependency), sha256=sha(dependency))
    monkeypatch.setitem(bundle.DEPENDENCY_PINS, ("3.13", "2.34"), bundle.dependency_pin([record]))
    catalog = SimpleNamespace(
        INDEX=json.dumps({"3.13-2.34-core": [dict(record, url=URL)]}),
        ENGINE=engine,
        ENGINE_SHA256=sha(engine),
    )
    calls = []

    def fetch(url, start, end, size):
        assert url == URL and size == len(dependency)
        calls.append((start, end))
        return dependency[start:end]

    monkeypatch.setattr(download, "_embedded", lambda: catalog)
    monkeypatch.setattr(download, "available", lambda: True)
    monkeypatch.setattr(download, "_CHUNK", 1024)
    monkeypatch.setattr(download, "_fetch", fetch)
    offer = server.rpc("worker_offer", **PLATFORM)
    digest = offer["manifest_sha256"]
    approved = dict(PLATFORM, manifest_sha256=digest, approved=True)
    root = Path(server.store) / ("local-bundle-" + digest)
    plan = dict(server.opts, **PLATFORM)
    del plan["bundle_directory"]
    plan["bundle_sha256"] = digest

    def step(index):
        return server.rpc("worker_download", index=index, **approved)

    def finish():
        current = offer
        for _ in range(10):
            if current["index"] == current["files"]:
                return current
            current = step(current["index"])
        pytest.fail("download did not converge")

    return SimpleNamespace(
        catalog=catalog,
        server=server,
        rpc=server.rpc,
        step=step,
        finish=finish,
        offer=offer,
        calls=calls,
        root=root,
        plan=plan,
        approved=approved,
        dependency=dependency,
    )


def test_inspect_download_reopen_review_cancel_and_reclaim(local):
    s = local.server
    assert s.rpc("inspect_host", **s.draft)["host"]["guided_download"] is True
    assert local.offer["total_bytes"] == len(local.dependency)
    assert not local.root.exists() and not local.calls
    first = local.step(0)
    assert first["cached_bytes"] == 1024 and first["complete_files"] == 0 and first["index"] == 0
    cold = targets.dispatch(s.store, "worker_offer", PLATFORM)
    assert cold["cached_bytes"] == 1024 and cold["manifest_sha256"] == first["manifest_sha256"]
    assert local.calls == [(0, 1024)]
    final = local.finish()
    assert final["cached_bytes"] == len(local.dependency) and final["complete_files"] == 1
    assert final["files"] == 3
    assert len(local.calls) == 2 and local.calls[-1] == (1024, len(local.dependency))
    for item in local.root.iterdir():
        assert item.is_file() and (item.stat().st_mode & 0o077) == 0
    local.finish()
    assert len(local.calls) == 2
    plan = s.rpc("plan_downloaded", **local.plan)["plan"]
    assert plan["bundle_sha256"] == final["manifest_sha256"]
    assert plan["download_glibc"] == "2.34" and plan["state"] == "planned"
    assert s.rpc("list")["setup_plans"] == [plan]
    assert not s.sent and not s.submitted
    with pytest.raises(ValueError, match="Finish or cancel"):
        s.rpc("worker_clear", **local.approved)
    s.rpc("cancel_setup", id=plan["id"], plan_sha256=plan["plan_sha256"])
    cleared = s.rpc("worker_clear", **local.approved)
    assert cleared["cached_bytes"] == 0 and not local.root.exists()
    assert Path(s.opts["bundle_directory"], "engine.whl").is_file()


@pytest.mark.parametrize(
    "patch",
    [
        {"approved": 1},
        {"approved": False},
        {"index": True},
        {"index": 3},
        {"index": -1},
        {"url": URL},
        {"bundle_directory": "."},
        {"manifest_sha256": "f" * 64},
        {"profile": "cpu"},
        {"glibc": "2.36"},
        {"python": "3.10"},
    ],
)
def test_selection_mismatch_or_missing_consent_never_fetches(local, patch):
    with pytest.raises(ValueError):
        local.rpc("worker_download", **(dict(local.approved, index=0) | patch))
    assert not local.calls and not local.root.exists()


@pytest.mark.parametrize(
    "patch",
    [
        {"bundle_directory": "/tmp/untrusted"},
        {"training": "cu126"},
        {"profile": "other"},
        {"bundle_sha256": "e" * 64},
        {"approved": True},
    ],
)
def test_renderer_cannot_substitute_folder_or_profile(local, patch):
    with pytest.raises(ValueError):
        local.rpc("plan_downloaded", **(local.plan | patch))
    assert not local.calls and not local.server.sent and not local.server.submitted


def test_digest_failure_removes_only_the_pending_file_and_allows_a_retry(local, monkeypatch):
    with monkeypatch.context() as patch:
        patch.setattr(download, "_fetch", lambda _, start, end, __: b"x" * (end - start))
        with pytest.raises(ValueError, match="checksum mismatch"):
            local.finish()
    assert not list(local.root.iterdir())
    local.finish()
    saved = local.root / DEPNAME
    saved.write_bytes(b"x" * len(local.dependency))
    with pytest.raises(ValueError, match="changed"):
        local.step(0)
    with pytest.raises(ValueError):
        local.rpc("plan_downloaded", **local.plan)
    assert not local.server.sent and not local.server.submitted
    local.rpc("worker_clear", **local.approved)
    assert not local.root.exists()


@pytest.mark.parametrize("attack", ["symlink", "hardlink", "extra", "folder"])
def test_storage_checks_never_change_other_files(local, attack):
    local.finish()
    other = local.root.parent / "unrelated.data"
    other.write_bytes(local.dependency)
    other.chmod(0o600)
    if attack == "folder":
        moved = local.root.with_name("moved")
        local.root.rename(moved)
        local.root.symlink_to(moved, target_is_directory=True)
    elif attack == "extra":
        (local.root / "notes.txt").write_bytes(b"do not remove")
    else:
        file = local.root / DEPNAME
        file.unlink()
        if attack == "symlink":
            file.symlink_to(other)
        else:
            os.link(other, file)
    before = sorted(local.root.iterdir())
    if attack != "extra":
        with pytest.raises(ValueError):
            local.step(0)
    with pytest.raises(ValueError):
        local.rpc("worker_clear", **local.approved)
    assert sorted(local.root.iterdir()) == before and other.read_bytes() == local.dependency


def test_exclusive_cache_and_storage_checks_precede_network(local, monkeypatch):
    project = SimpleNamespace(root=Path(local.server.store))
    with download._lock(project), pytest.raises(ValueError):
        local.step(0)
    monkeypatch.setattr(download.shutil, "disk_usage", lambda _: SimpleNamespace(free=0))
    with pytest.raises(ValueError, match="Insufficient storage"):
        local.step(0)
    assert not local.calls


def test_catalog_integrity_checked_before_network(local):
    initial = local.catalog.INDEX
    for change in (
        "https://example.invalid/other.whl",
        URL + "?target=other",
        URL.replace("fixture", "wrong"),
    ):
        local.catalog.INDEX = initial.replace(URL, change)
        with pytest.raises(ValueError, match="source"):
            local.step(0)
    local.catalog.INDEX = initial
    local.catalog.ENGINE += b"x"
    with pytest.raises(ValueError):
        local.step(0)
    assert not local.calls


@pytest.mark.parametrize(
    "defect", ["redirect", "extra", "short", "encoded", "mismatched", "full", None]
)
def test_https_reads_only_the_exact_pinned_byte_range(monkeypatch, defect):
    class Response(io.BytesIO):
        status = 200 if defect == "full" else 206
        headers = {"Content-Range": "bytes 3-4/8" if defect == "mismatched" else "bytes 2-3/8"}

        def geturl(self):
            return URL if defect != "redirect" else URL + "/other"

    if defect == "encoded":
        Response.headers["Content-Encoding"] = "gzip"

    def fetch(request, timeout):
        assert request.full_url == URL and request.get_header("Range") == "bytes=2-3"
        assert request.get_header("Accept-encoding") == "identity"
        data = {"extra": b"234", "short": b"2"}.get(defect, b"23")
        return Response(data)

    def opener(*args):
        assert args[0].proxies == {}
        assert isinstance(args[1], download._NoRedirect)
        return SimpleNamespace(open=fetch)

    monkeypatch.setattr(download.urllib.request, "build_opener", opener)
    if defect:
        with pytest.raises(ValueError):
            download._fetch(URL, 2, 4, 8)
    else:
        assert download._fetch(URL, 2, 4, 8) == b"23"
        with pytest.raises(ValueError, match="redirected"):
            download._NoRedirect().redirect_request()
