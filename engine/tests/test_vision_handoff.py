from __future__ import annotations

import base64
import copy
import hashlib
import io
import json
import os

import pytest
from PIL import Image

from loci_engine.vision_handoff import write_vision_handoff

pytestmark = pytest.mark.skipif(
    os.name != "nt" and os.open not in os.supports_dir_fd, reason="Native directory publisher"
)


@pytest.fixture
def payload():
    output = io.BytesIO()
    Image.new("RGB", (32, 24), (12, 35, 89)).save(output, format="PNG")
    frame = {
        "image": "data:image/png;base64," + base64.b64encode(output.getvalue()).decode(),
        "source_id": "a" * 32,
        "source_sha256": "b" * 64,
        "rendering": {"output_size": [32, 24], "display_only": True},
    }
    context = {
        "schema": "loci.vision-context/v1",
        "status": "provisional-visualization",
        "scientific_validation": "not established",
        "source_id": frame["source_id"],
        "source_sha256": frame["source_sha256"],
        "rendering": copy.deepcopy(frame["rendering"]),
    }
    return frame, context


def test_bundle_is_provisional_hash_bound_and_non_overwriting(tmp_path, payload):
    frame, context = payload
    target = tmp_path / "experiment.loci-vision"
    receipt = write_vision_handoff(target, frame=frame, context=context)
    assert set(receipt) == {
        "schema",
        "source_id",
        "source_sha256",
        "basename",
        "artifacts",
        "status",
    }
    assert receipt["schema"] == "loci.vision-handoff-receipt/v1"
    assert receipt["basename"] == target.name
    assert set(p.name for p in target.iterdir()) == {
        "image.png",
        "context.json",
        "README.md",
        "manifest.json",
    }
    manifest = json.loads((target / "manifest.json").read_text())
    assert manifest["status"] == receipt["status"] == "provisional-visualization"
    assert json.loads((target / "context.json").read_text()) == context
    for name, meta in receipt["artifacts"].items():
        data = (target / name).read_bytes()
        assert len(data) == meta["size_bytes"]
        assert hashlib.sha256(data).hexdigest() == meta["sha256"]
        if name != "manifest.json":
            assert meta == manifest["artifacts"][name]
    with pytest.raises(FileExistsError):
        write_vision_handoff(target, frame=frame, context=context)
    assert not list(tmp_path.glob(".loci-vision-*"))


@pytest.mark.parametrize(
    "change",
    [
        {"source_id": "c" * 32},
        {"source_sha256": "c" * 64},
        {"status": "reviewed"},
        {"rendering": {"display_only": False}},
        {"source_path": "/private/source.tif"},
        {"scientific_validation": "validated"},
    ],
)
def test_mismatched_or_false_context_never_publishes(tmp_path, payload, change):
    frame, context = payload
    with pytest.raises(ValueError):
        write_vision_handoff(
            tmp_path / "bad.loci-vision", frame=frame, context={**context, **change}
        )
    assert not list(tmp_path.iterdir())


def test_invalid_or_oversized_png_is_rejected_before_staging(tmp_path, payload):
    frame, context = payload
    for encoded in ("data:image/png;base64,notbase64!", "data:image/svg+xml;base64,YQ=="):
        with pytest.raises(ValueError):
            write_vision_handoff(
                tmp_path / "bad.loci-vision", frame={**frame, "image": encoded}, context=context
            )
    output = io.BytesIO()
    Image.new("L", (2049, 2)).save(output, format="PNG")
    frame["image"] = "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()
    with pytest.raises(ValueError, match="dimensions"):
        write_vision_handoff(tmp_path / "bad.loci-vision", frame=frame, context=context)
    assert not list(tmp_path.iterdir())


def test_revocation_after_staging_removes_private_files(tmp_path, payload):
    frame, context = payload
    calls = 0

    def guard():
        nonlocal calls
        calls += 1
        if calls == 2:
            raise PermissionError("Revoked")

    with pytest.raises(PermissionError, match="Revoked"):
        write_vision_handoff(
            tmp_path / "denied.loci-vision", frame=frame, context=context, guard=guard
        )
    assert calls == 2
    assert not list(tmp_path.iterdir())


def test_staged_image_tampering_is_rejected(tmp_path, payload):
    frame, context = payload

    def guard():
        for stage in tmp_path.glob(".loci-vision-*"):
            image = stage / "image.png"
            data = bytearray(image.read_bytes())
            data[-1] ^= 1
            image.write_bytes(data)

    with pytest.raises(ValueError, match="changed"):
        write_vision_handoff(
            tmp_path / "bad.loci-vision", frame=frame, context=context, guard=guard
        )
    assert not list(tmp_path.iterdir())


def test_symlink_parent_and_existing_destination_are_rejected(tmp_path, payload):
    frame, context = payload
    actual = tmp_path / "actual"
    actual.mkdir()
    link = tmp_path / "link"
    target = tmp_path / "exists.loci-vision"
    if os.name == "nt":
        import _winapi

        for alias in (link, target):
            _winapi.CreateJunction(str(actual), str(alias))
        with pytest.raises((OSError, ValueError)):
            write_vision_handoff(link / "bad.loci-vision", frame=frame, context=context)
    else:
        link.symlink_to(actual, target_is_directory=True)
        target.symlink_to(actual, target_is_directory=True)
        with pytest.raises(ValueError, match="canonical"):
            write_vision_handoff(link / "bad.loci-vision", frame=frame, context=context)
    with pytest.raises(FileExistsError):
        write_vision_handoff(target, frame=frame, context=context)
    assert not list(actual.iterdir())


def test_parent_swap_cannot_redirect_publication(tmp_path, payload):
    frame, context = payload
    parent = tmp_path / "chosen"
    parent.mkdir()
    archived = tmp_path / "original"
    other = tmp_path / "other"
    other.mkdir()

    def guard():
        if list(parent.glob(".loci-vision-*")):
            parent.rename(archived)
            parent.symlink_to(other, target_is_directory=True)

    if os.name == "nt":
        # The pinned parent denies rename before the swap can take place.
        with pytest.raises(PermissionError) as denied:
            write_vision_handoff(
                parent / "bad.loci-vision", frame=frame, context=context, guard=guard
            )
        assert denied.value.winerror == 32
        assert not list(parent.iterdir())
        assert not archived.exists()
        assert not list(other.iterdir())
        return
    with pytest.raises(ValueError, match="identity"):
        write_vision_handoff(parent / "bad.loci-vision", frame=frame, context=context, guard=guard)
    assert not list(other.iterdir())
    assert not list(archived.iterdir())


@pytest.mark.parametrize("reason", ["Policy revoked", "Source changed"])
def test_authority_change_during_artifact_verification_never_publishes(
    tmp_path, payload, monkeypatch, reason
):
    frame, context = payload
    original_read = os.read
    revoked = False

    def read(descriptor, count):
        nonlocal revoked
        data = original_read(descriptor, count)
        revoked = True
        return data

    def guard():
        if revoked:
            raise PermissionError(reason)

    if os.name == "nt":
        from loci_engine.virtual_stain_windows import WindowsBundle

        verify = WindowsBundle.verify

        def revoke(bundle, records):
            nonlocal revoked
            verify(bundle, records)
            revoked = True

        monkeypatch.setattr(WindowsBundle, "verify", revoke)
    else:
        monkeypatch.setattr(os, "read", read)
    with pytest.raises(PermissionError, match=reason):
        write_vision_handoff(
            tmp_path / "denied.loci-vision", frame=frame, context=context, guard=guard
        )
    assert revoked
    assert not list(tmp_path.iterdir())


@pytest.mark.skipif(os.name != "nt", reason="NTFS handle and rename semantics")
def test_windows_recheck_after_rename_rolls_back_only_owned_bundle(tmp_path, payload):
    from loci_engine.windows_paths import local_io_path

    frame, context = payload
    parent = tmp_path
    while len(str(parent)) < 220:
        parent /= "試験資料 0123456789"
    parent.mkdir(parents=True)
    target = parent / ("a" * 52 + ".loci-vision")
    protected = parent / "unrelated.txt"
    protected.write_bytes(b"keep")

    def guard():
        if local_io_path(target).is_dir():
            raise PermissionError("Revoked after rename")

    with pytest.raises(PermissionError, match="Revoked after rename"):
        write_vision_handoff(target, frame=frame, context=context, guard=guard)
    assert list(parent.iterdir()) == [protected]
    assert protected.read_bytes() == b"keep"
    receipt = write_vision_handoff(target, frame=frame, context=context)
    image = local_io_path(target / "image.png").read_bytes()
    assert hashlib.sha256(image).hexdigest() == receipt["artifacts"]["image.png"]["sha256"]
