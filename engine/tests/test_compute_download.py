"""A matched catalog is local metadata. Approval covers precisely one digest."""

import hashlib
import io
import json
import os
import sys
import zipfile
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

import pytest
from test_compute_provision import Session

from loci_engine import compute_bundle as bundle
from loci_engine import compute_download as download
from loci_engine import compute_targets as targets
from loci_engine.windows_paths import local_io_path

PLATFORM = dict(python="3.13", glibc="2.34", profile="core")
DEPNAME = "fixture-1-py3-none-any.whl"
URL = "https://files.pythonhosted.org/packages/ab/cd/" + "e" * 60 + "/" + DEPNAME
NATIVE = pytest.mark.skipif(os.name != "nt", reason="requires Windows NTFS")


def sha(value):
    return hashlib.sha256(value).hexdigest()


def archive(entries):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as wheel:
        for name, body in entries.items():
            wheel.writestr(name, body)
    return output.getvalue()


def test_frozen_platform_and_catalog_required(monkeypatch):
    from loci_engine import runtime_windows

    windows = SimpleNamespace(platform="win32", frozen=False)
    catalog = object()
    monkeypatch.setattr(download, "sys", windows)
    monkeypatch.setitem(sys.modules, "_loci_compute_catalog", catalog)
    monkeypatch.setattr(runtime_windows, "supported", lambda: True)
    assert not download.available()
    windows.frozen = True
    assert download.available() and download._embedded() is catalog
    monkeypatch.setattr(runtime_windows, "supported", lambda: False)
    assert not download.available()
    windows.platform = "linux"
    assert not download.available()
    windows.platform = "darwin"
    assert download._embedded() is catalog


def test_no_catalog_falls_back_to_manually_verified_folder(monkeypatch):
    monkeypatch.setattr(download, "sys", SimpleNamespace(platform="darwin", frozen=True))
    monkeypatch.setitem(sys.modules, "_loci_compute_catalog", None)
    assert not download.available()
    assert download.dispatch(None, "worker_offer", PLATFORM) == {"available": False}
    for op in ("worker_download", "worker_clear", "plan_downloaded"):
        with pytest.raises(ValueError, match="offline"):
            download.dispatch(None, op, PLATFORM)


@pytest.fixture
def local(tmp_path, monkeypatch):
    # Keep the OpenSSH config lookup inside this fixture too.
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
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
    monkeypatch.setattr(download, "_CHUNK", 1024)
    monkeypatch.setattr(download, "_fetch", fetch)
    offer = server.rpc("worker_offer", **PLATFORM)
    digest = offer["manifest_sha256"]
    approved = dict(PLATFORM, manifest_sha256=digest, approved=True)
    root = Path(server.store) / ("local-bundle-" + digest)
    plan = dict(server.opts, **PLATFORM)
    del plan["bundle_directory"]
    plan["bundle_sha256"] = digest

    def step(index, consent=approved):
        return server.rpc("worker_download", index=index, **consent)

    def finish(current=offer, consent=approved):
        for _ in range(10):
            if current["index"] == current["files"]:
                return current
            current = step(current["index"], consent)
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
    if os.name == "nt":
        from loci_engine import windows_files as files

        with files.directory(local.root, private_leaf=True) as folder:
            files.check_confidential(folder.fd)
            for item in local.root.iterdir():
                with os.fdopen(files.open_regular(folder.fd, item.name), "rb") as stream:
                    files.check_confidential(stream.fileno())
    else:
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


def test_interrupted_range_resumes_only_after_reapproval(local, monkeypatch):
    local.step(0)
    with monkeypatch.context() as patch:

        def disconnected(*args):
            raise OSError("private local path")

        patch.setattr(download, "_fetch", disconnected)
        with pytest.raises(ValueError, match="download stopped") as error:
            local.step(0)
        assert "private local path" not in str(error.value)
    cold = local.rpc("worker_offer", **PLATFORM)
    assert cold["cached_bytes"] == 1024 and cold["complete_files"] == 0
    with pytest.raises(ValueError):
        local.rpc("worker_download", index=0, **(local.approved | {"approved": False}))
    assert local.calls == [(0, 1024)]
    local.finish()
    assert local.calls[-1] == (1024, len(local.dependency))
    assert (local.root / DEPNAME).read_bytes() == local.dependency


@pytest.mark.parametrize("profile", ["cpu", "cu126"])
def test_training_cache_uses_only_the_selected_pinned_torch_url(local, monkeypatch, profile):
    options = dict(PLATFORM, profile=profile)
    name = f"torch-2.13.0+{profile}-cp313-cp313-manylinux_2_28_x86_64.whl"
    url = f"https://download-r2.pytorch.org/whl/{profile}/" + name.replace("+", "%2B")
    record = dict(name=name, size=len(local.dependency), sha256=sha(local.dependency))
    monkeypatch.setitem(bundle.TRAINING_PINS, profile, bundle.dependency_pin([record]))
    local.catalog.INDEX = json.dumps({f"3.13-2.34-{profile}": [dict(record, url=url)]})
    offer = local.rpc("worker_offer", **options)
    digest = offer["manifest_sha256"]
    assert digest != local.offer["manifest_sha256"]

    def fetch(source, start, end, size):
        assert source == url and size == len(local.dependency)
        local.calls.append((start, end))
        return local.dependency[start:end]

    monkeypatch.setattr(download, "_fetch", fetch)
    local.finish(offer, dict(options, manifest_sha256=digest, approved=True))
    assert local.calls == [(0, 1024), (1024, len(local.dependency))]
    root = local.root.with_name("local-bundle-" + digest)
    assert bundle.read_bundle(root, digest)["training"] == profile
    assert not local.root.exists() and not local.server.sent and not local.server.submitted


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
    other = local.root.parent / "unrelated" / "other.data"
    other.parent.mkdir()
    other.write_bytes(local.dependency)
    other.chmod(0o600)

    def redirect(path, target):
        if os.name == "nt":
            import _winapi

            # A junction exercises reparse rejection without symlink privilege.
            _winapi.CreateJunction(str(target if target.is_dir() else target.parent), str(path))
        else:
            path.symlink_to(target, target_is_directory=target.is_dir())

    if attack == "folder":
        moved = local.root.with_name("moved")
        local.root.rename(moved)
        redirect(local.root, moved)
    elif attack == "extra":
        (local.root / "notes.txt").write_bytes(b"do not remove")
    else:
        file = local.root / DEPNAME
        file.unlink()
        if attack == "symlink":
            redirect(file, other)
        else:
            os.link(other, file)
    before = sorted(local.root.iterdir())
    if attack != "extra":
        with pytest.raises(ValueError):
            local.step(0)
    with pytest.raises(ValueError):
        local.rpc("worker_clear", **local.approved)
    assert sorted(local.root.iterdir()) == before and other.read_bytes() == local.dependency


def test_linked_partial_never_resumed_or_removed(local):
    local.step(0)
    [part] = local.root.iterdir()
    part = local_io_path(part)
    other = local.root.parent / "unrelated.data"
    os.link(part, other)
    assert part.samefile(other) and part.stat().st_nlink == 2
    for action in (lambda: local.step(0), lambda: local.rpc("worker_clear", **local.approved)):
        with pytest.raises(ValueError):
            action()
    assert part.read_bytes() == other.read_bytes() == local.dependency[:1024]
    assert local.calls == [(0, 1024)]


@NATIVE
def test_ntfs_holds_directory_and_partial_through_each_fetch(local, monkeypatch):
    fetch = download._fetch

    def checked(*args):
        [part] = local.root.iterdir()
        part = local_io_path(part)
        for path in (local.root, part):
            with pytest.raises(PermissionError) as denied:
                path.rename(path.with_name("moved"))
            assert denied.value.winerror in (5, 32)
        with pytest.raises(PermissionError):
            part.write_bytes(b"changed")
        return fetch(*args)

    monkeypatch.setattr(download, "_fetch", checked)
    local.finish()
    assert (local.root / DEPNAME).read_bytes() == local.dependency
    assert local.calls == [(0, 1024), (1024, len(local.dependency))]


@NATIVE
def test_ntfs_publication_never_overwrites_and_full_partial_retries_offline(local, monkeypatch):
    from loci_engine import windows_files as files

    local.step(0)
    target = local.root / DEPNAME
    [pending] = local.root.iterdir()
    pending = local_io_path(pending)
    rename = files.rename

    def collision(fd, name, **kwargs):
        assert name == target.name
        target.write_bytes(b"unrelated")
        rename(fd, name, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(files, "rename", collision)
        with pytest.raises(ValueError):
            local.step(0)
    with pytest.raises(ValueError):
        local.rpc("worker_clear", **local.approved)
    assert target.read_bytes() == b"unrelated" and pending.read_bytes() == local.dependency
    target.unlink()
    local.finish()
    assert local.calls == [(0, 1024), (1024, len(local.dependency))]
    assert target.read_bytes() == local.dependency and not pending.exists()


@NATIVE
@pytest.mark.parametrize("entry", ["folder", "partial", "wheel"])
def test_ntfs_no_public_read_grants(local, entry):
    import subprocess

    if entry == "wheel":
        local.finish()
        path = local.root / DEPNAME
    else:
        local.step(0)
        path = local.root if entry == "folder" else next(local.root.iterdir())
    # Give icacls a short name for the same NTFS file. Remove that extra link
    # before the guard runs so only the public read grant can cause rejection.
    physical = local_io_path(path)
    subject = path
    if entry == "partial":
        subject = local.root.parent / "partial-for-acl"
        subject.hardlink_to(physical)
    try:
        subprocess.run(
            [
                str(Path(os.environ["SYSTEMROOT"]) / "System32/icacls.exe"),
                str(subject),
                "/grant",
                "*S-1-1-0:(R)",
            ],
            check=True,
            capture_output=True,
        )
    finally:
        if subject != path:
            subject.unlink()
            assert physical.stat().st_nlink == 1
    before = list(local.calls)
    with pytest.raises(ValueError):
        local.step(0)
    with pytest.raises(ValueError):
        local.rpc("worker_clear", **local.approved)
    if entry == "wheel":
        with pytest.raises(ValueError):
            local.rpc("plan_downloaded", **local.plan)
    assert physical.exists() and local.calls == before and not local.server.sent


def test_exclusive_cache_and_storage_checks_precede_network(local, monkeypatch):
    if os.name == "nt":
        from loci_engine.compute_targets_windows import store

        context = store(local.server.store)
    else:
        context = nullcontext(SimpleNamespace(root=Path(local.server.store)))
    with context as project, download._lock(project), pytest.raises(ValueError):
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
