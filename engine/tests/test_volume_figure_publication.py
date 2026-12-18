from __future__ import annotations

import hashlib
import os
from pathlib import Path

import pytest

from loci_engine import volume_figure_publication as publication
from loci_engine.worker import dispatch


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _request(tmp_path: Path) -> tuple[dict[str, object], Path, Path]:
    staging = tmp_path / ".loci-volume-figure-stage"
    staging.mkdir()
    image = staging / "image.png"
    manifest = staging / "manifest.json"
    image.write_bytes(b"png")
    manifest.write_bytes(b"{}\n")
    parent_stat = tmp_path.stat()
    stage_stat = staging.stat()
    destination = tmp_path / "Figure.loci-figure"
    return (
        {
            "parent": str(tmp_path),
            "staging": str(staging),
            "destination": str(destination),
            "parent_identity": {
                "device": str(parent_stat.st_dev),
                "inode": str(parent_stat.st_ino),
            },
            "staging_identity": {
                "device": str(stage_stat.st_dev),
                "inode": str(stage_stat.st_ino),
            },
            "artifacts": [
                {"name": "image.png", "sha256": _sha256(image), "size_bytes": 3},
                {"name": "manifest.json", "sha256": _sha256(manifest), "size_bytes": 3},
            ],
        },
        staging,
        destination,
    )


def test_worker_publishes_verified_bundle(tmp_path: Path) -> None:
    request, staging, destination = _request(tmp_path)

    assert dispatch("publish_volume_figure", request) == {"published": True}
    assert not staging.exists()
    assert sorted(item.name for item in destination.iterdir()) == ["image.png", "manifest.json"]


def test_rejects_extra_or_changed_staged_artifacts(tmp_path: Path) -> None:
    request, staging, destination = _request(tmp_path)
    (staging / "extra.txt").write_text("unexpected")

    with pytest.raises(ValueError, match="exactly two"):
        publication.publish_volume_figure(request)
    assert staging.is_dir()
    assert not destination.exists()

    (staging / "extra.txt").unlink()
    (staging / "image.png").write_bytes(b"bad")
    with pytest.raises(ValueError, match="has changed"):
        publication.publish_volume_figure(request)


def test_native_publish_refuses_raced_empty_destination(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    request, staging, destination = _request(tmp_path)
    if os.name == "nt":
        from loci_engine import windows_files as backend

        hook = "rename"
    else:
        backend, hook = publication, "_rename_noreplace"
    original = getattr(backend, hook)

    def race(source: str, target: str, **kwargs: object) -> None:
        destination.mkdir()
        original(source, target, **kwargs)

    monkeypatch.setattr(backend, hook, race)
    with pytest.raises(FileExistsError):
        publication.publish_volume_figure(request)
    assert staging.is_dir()
    assert destination.is_dir()


def test_native_publish_refuses_raced_symlink_destination(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    request, staging, destination = _request(tmp_path)
    redirect = tmp_path / "redirect"
    redirect.mkdir()
    if os.name == "nt":
        from loci_engine import windows_files as backend

        hook = "rename"
    else:
        backend, hook = publication, "_rename_noreplace"
    original = getattr(backend, hook)

    def race(source: str, target: str, **kwargs: object) -> None:
        if os.name == "nt":
            import _winapi

            _winapi.CreateJunction(str(redirect), str(destination))
        else:
            os.symlink(redirect, destination)
        original(source, target, **kwargs)

    monkeypatch.setattr(backend, hook, race)
    with pytest.raises(FileExistsError):
        publication.publish_volume_figure(request)
    assert staging.is_dir()
    if os.name == "nt":
        assert destination.is_junction()
        destination.rmdir()
    else:
        assert destination.is_symlink()


@pytest.mark.skipif(os.name != "nt", reason="Windows NTFS volume serial and file index")
def test_node_and_worker_pin_same_export_folder(tmp_path: Path) -> None:
    import ctypes as ct
    from ctypes import wintypes

    parent = tmp_path / "助手"
    parent.mkdir()
    request, staging, target = _request(parent)
    # Independently obtain the DWORD volume serial used by libuv. A Python
    # caller also retains its full-width ID and must match it at publication.
    serial = wintypes.DWORD()
    volume = ct.WinDLL("kernel32", use_last_error=True).GetVolumeInformationW
    assert volume(parent.anchor, None, 0, ct.byref(serial), None, None, None, 0)
    for path, key in ((parent, "parent_identity"), (staging, "staging_identity")):
        info = path.stat()
        args = {"directory": str(path), "device": str(serial.value), "inode": str(info.st_ino)}
        assert dispatch("windows_export_directory_identity", args) == request[key]
        for field, value in (("device", serial.value ^ 1), ("inode", info.st_ino ^ 1)):
            with pytest.raises(ValueError, match="changed"):
                dispatch("windows_export_directory_identity", {**args, field: str(value)})
        with pytest.raises(ValueError):
            dispatch("windows_export_directory_identity", {**args, "device": "0" + args["device"]})
        with pytest.raises(ValueError, match="identity changed"):
            publication.publish_volume_figure(
                {**request, key: {"device": str(info.st_dev ^ (1 << 32)), "inode": args["inode"]}}
            )
        assert not target.exists()
    assert publication.publish_volume_figure(request) == {"published": True}


@pytest.mark.skipif(os.name != "nt", reason="Windows NTFS directory binding")
def test_replaced_staging_directory_is_not_published(tmp_path: Path) -> None:
    import _winapi

    request, staging, target = _request(tmp_path)
    other = tmp_path / "moved"
    staging.rename(other)
    _winapi.CreateJunction(str(other), str(staging))
    try:
        with pytest.raises((ValueError, OSError)):
            publication.publish_volume_figure(request)
        assert not target.exists()
        assert (other / "image.png").read_bytes() == b"png"
    finally:
        staging.rmdir()
