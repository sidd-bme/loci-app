"""Exercise the frozen-worker reader using tiny inert archives and a test pin."""

import hashlib
import json
import os
import stat
import zipfile
from pathlib import Path

import pytest
from local_links import directory_link, file_link

from loci_engine import compute_bundle as bundle

DEPENDENCY = "dependency-1.0-py3-none-any.whl"
TARGET = ("3.13", "2.34")


def _record(path: Path) -> dict:
    raw = path.read_bytes()
    return {"name": path.name, "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}


def _engine(path: Path, version=bundle.ENGINE_VERSION, tag="py3-none-any") -> None:
    info = f"loci_engine-{bundle.ENGINE_VERSION}.dist-info/"
    with zipfile.ZipFile(path / bundle.ENGINE_WHEEL, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("loci_engine/__init__.py", "raise RuntimeError('never import')")
        archive.writestr("loci_engine/worker.py", "raise RuntimeError('never execute')")
        archive.writestr(info + "METADATA", f"Name: loci-engine\nVersion: {version}\n")
        archive.writestr(info + "WHEEL", f"Wheel-Version: 1.0\nTag: {tag}\n")
        archive.writestr(info + "RECORD", "")


def _write(path: Path, raw: bytes) -> str:
    (path / "manifest.json").write_bytes(raw)
    return hashlib.sha256(raw).hexdigest()


def _manifest(path: Path) -> dict:
    return {
        "schema": "loci.compute-bundle/v1",
        "python": TARGET[0],
        "arch": "x86_64",
        "glibc": TARGET[1],
        "engine_version": bundle.ENGINE_VERSION,
        "wheels": [_record(path / DEPENDENCY), _record(path / bundle.ENGINE_WHEEL)],
    }


@pytest.fixture
def directory(tmp_path, monkeypatch):
    path = tmp_path / "private"
    path.mkdir()
    _engine(path)
    with zipfile.ZipFile(path / DEPENDENCY, "w") as archive:
        archive.writestr("dependency.py", "raise RuntimeError('never import')")
    pin = bundle.dependency_pin([_record(path / DEPENDENCY)])
    monkeypatch.setitem(bundle.DEPENDENCY_PINS, TARGET, pin)
    return path


def test_exact_raw_manifest_and_whole_inventory(directory):
    doc = _manifest(directory)
    digest = _write(directory, json.dumps(doc).encode())
    assert bundle.read_bundle(directory, digest) == doc
    _write(directory, json.dumps(doc, indent=2).encode())
    with pytest.raises(bundle.BundleError, match="manifest SHA-256"):
        bundle.read_bundle(directory, digest)


@pytest.mark.parametrize(
    "changes",
    [
        {"schema": "loci.compute-bundle/v2"},
        {"python": "3.13.1"},
        {"python": "3.12"},
        {"arch": "aarch64"},
        {"glibc": "2.28"},
        {"engine_version": "0.1.0"},
        {"source": "unknown"},
        {"wheels": []},
        {"wheels": [{}] * 129},
        {"wheels": None},
    ],
)
def test_rejects_invalid_manifest_even_when_digest_matches(directory, changes):
    digest = _write(directory, json.dumps(_manifest(directory) | changes).encode())
    with pytest.raises(bundle.BundleError):
        bundle.read_bundle(directory, digest)


@pytest.mark.parametrize(
    "change",
    [
        {"size": True},
        {"size": -1},
        {"size": 1.5},
        {"size": float("nan")},
        {"size": float("inf")},
        {"size": bundle.MAX_WHEEL_BYTES + 1},
        {"sha256": "A" * 64},
        {"sha256": "0" * 63},
        {"sha256": "0" * 64},
        {"name": "../" + DEPENDENCY},
        {"name": "/" + DEPENDENCY},
        {"name": "-f.whl"},
        {"name": "unsafe\\file.whl"},
        {"name": "unsafe;echo.whl"},
        {"name": "dependency-1.0-cp313-cp313t-win_amd64.whl"},
        {"url": "file:///private"},
    ],
)
def test_rejects_invalid_or_substituted_records(directory, change):
    doc = _manifest(directory)
    doc["wheels"][0].update(change)
    digest = _write(directory, json.dumps(doc).encode())
    with pytest.raises(bundle.BundleError):
        bundle.read_bundle(directory, digest)


def test_noncanonical_and_duplicate_inventory(directory):
    doc = _manifest(directory)
    dep, engine = doc["wheels"]
    for wheels in ([engine], [dep, dep, engine], [engine, dep]):
        digest = _write(directory, json.dumps(doc | {"wheels": wheels}).encode())
        with pytest.raises(bundle.BundleError):
            bundle.read_bundle(directory, digest)


def test_rejects_ambiguous_or_oversized_json(directory):
    raw = json.dumps(_manifest(directory)).encode()
    for malformed in (
        b'{"arch":"x86_64",' + raw[1:],
        raw.replace(b'"size":', b'"size":0,"size":'),
        raw + b" " * 65536,
        b"[" * 5000,
        b"\xff",
    ):
        digest = _write(directory, malformed)
        with pytest.raises(bundle.BundleError):
            bundle.read_bundle(directory, digest)


@pytest.mark.parametrize("name", ["manifest.json", bundle.ENGINE_WHEEL, DEPENDENCY])
@pytest.mark.parametrize("operation", ["remove", "symlink", "hardlink", "corrupt"])
def test_missing_linked_or_corrupt_files_fail_without_path_leaks(directory, name, operation):
    digest = _write(directory, json.dumps(_manifest(directory)).encode())
    path = directory / name
    saved = path.rename(directory.parent / "private-path")
    if operation == "symlink":
        file_link(path, saved)
    elif operation == "hardlink":
        path.hardlink_to(saved)
    elif operation == "corrupt":
        path.write_bytes(b"X" + saved.read_bytes()[1:])
    with pytest.raises(bundle.BundleError) as exc:
        bundle.read_bundle(directory, digest)
    assert "private" not in str(exc.value)


def test_directory_links_and_unlisted_entries_rejected(directory):
    digest = _write(directory, json.dumps(_manifest(directory)).encode())
    link = directory.parent / "link"
    directory_link(link, directory)
    with pytest.raises(bundle.BundleError):
        bundle.read_bundle(link, digest)
    (directory / ".unexpected").mkdir()
    with pytest.raises(bundle.BundleError, match="Unexpected"):
        bundle.read_bundle(directory, digest)


def test_replacement_during_validation_is_rejected(directory):
    path = directory / DEPENDENCY
    backup = directory.parent / "backup"
    if os.name == "nt":
        # The NTFS reader denies delete sharing for the lifetime of the handle.
        original = path.stat()
        with bundle.open_plain(path, 1024) as stream:
            with pytest.raises(PermissionError) as denied:
                path.rename(backup)
            assert denied.value.winerror in (5, 32)
            assert os.path.samestat(original, os.fstat(stream.fileno()))
            assert os.path.samestat(original, path.stat()) and not backup.exists()
        assert os.path.samestat(original, path.rename(backup).stat())
        return
    with pytest.raises(bundle.BundleError, match="changed"), bundle.open_plain(path, 1024):
        saved = path.rename(backup)
        path.write_bytes(saved.read_bytes())


@pytest.mark.parametrize(
    "member",
    [
        "loci_engine/../escape",
        "/absolute",
        "loci_engine/C:/file",
        "loci_engine/\\escape",
        "loci_engine/run.pth",
        "loci_engine//empty_component",
        "loci_engine/./relative",
        "loci_engine/control\ncharacter",
        "loci_engine/link",
        "sitecustomize.py",
        "other_package/__init__.py",
    ],
)
def test_rejects_unsafe_zip_members_even_with_trusted_digest(directory, member):
    with zipfile.ZipFile(directory / bundle.ENGINE_WHEEL, "a") as archive:
        item = zipfile.ZipInfo(member)
        if member.endswith("/link"):
            item.external_attr = (stat.S_IFLNK | 0o777) << 16
        archive.writestr(item, "untrusted")
    digest = _write(directory, json.dumps(_manifest(directory)).encode())
    with pytest.raises(bundle.BundleError):
        bundle.read_bundle(directory, digest)


@pytest.mark.parametrize("change", ["tag", "version", "not-zip", "duplicate"])
def test_rejects_invalid_engine_archive(directory, change):
    if change == "tag":
        _engine(directory, tag="cp313-cp313-win_amd64")
    elif change == "version":
        _engine(directory, version="9.9.9")
    elif change == "not-zip":
        (directory / bundle.ENGINE_WHEEL).write_bytes(b"not a wheel")
    else:
        with (
            zipfile.ZipFile(directory / bundle.ENGINE_WHEEL, "a") as archive,
            pytest.warns(UserWarning, match="Duplicate"),
        ):
            archive.writestr("loci_engine/worker.py", "duplicate")
    digest = _write(directory, json.dumps(_manifest(directory)).encode())
    with pytest.raises(bundle.BundleError):
        bundle.read_bundle(directory, digest)


def test_finder_metadata_never_adds_to_transfer_set(directory):
    doc = _manifest(directory)
    raw = json.dumps(doc).encode()
    digest = _write(directory, raw)
    signature = b"\x00\x05\x16\x07\x00\x02\x00\x00"
    (directory / ".DS_Store").write_bytes(b"\x00\x00\x00\x01Bud1")
    for source in ["manifest.json", DEPENDENCY, bundle.ENGINE_WHEEL]:
        (directory / ("._" + source)).write_bytes(signature + b"Mac OS X")
    assert bundle.read_bundle(directory, digest) == doc
    (directory / "._absent.whl").write_bytes(signature)
    with pytest.raises(bundle.BundleError):
        bundle.read_bundle(directory, digest)


@pytest.mark.parametrize("defect", ["link", "directory", "bytes", "oversize"])
def test_finder_metadata_exception_is_bounded(directory, defect):
    digest = _write(directory, json.dumps(_manifest(directory)).encode())
    target = directory / "._manifest.json"
    if defect == "link":
        # Keep the manifest itself unlinked. A real AppleDouble signature would
        # pass the metadata exception if the reader followed this link.
        metadata = directory.parent / "metadata"
        metadata.write_bytes(b"\x00\x05\x16\x07\x00\x02\x00\x00")
        file_link(target, metadata)
    elif defect == "directory":
        target.mkdir()
    elif defect == "oversize":
        target.write_bytes(b"\x00\x05\x16\x07\x00\x02\x00\x00" + bytes(1 << 20))
    else:
        target.write_bytes(b"unrecognized")
    with pytest.raises(bundle.BundleError):
        bundle.read_bundle(directory, digest)


@pytest.mark.parametrize("profile", ["cpu", "cu126"])
def test_training_manifest_has_independent_pin_and_exact_torch_name(
    directory, monkeypatch, profile
):
    doc = _manifest(directory)
    torch = directory / f"torch-2.13.0+{profile}-cp313-cp313-manylinux_2_28_x86_64.whl"
    with zipfile.ZipFile(torch, "w") as z:
        z.writestr("torch/fixture.txt", "inert fixture")
    doc["wheels"].append(_record(torch))
    doc.update(schema=bundle.TRAINING_SCHEMA, training=profile)

    def verify():
        raw = json.dumps(doc).encode()
        return bundle.read_bundle(directory, _write(directory, raw))

    with pytest.raises(bundle.BundleError, match="locked Linux training"):
        verify()
    deps = [rec for rec in doc["wheels"] if rec["name"] != bundle.ENGINE_WHEEL]
    monkeypatch.setitem(bundle.TRAINING_PINS, profile, bundle.dependency_pin(deps))
    assert verify() == doc
    for key, wrong in [
        ("schema", bundle.SCHEMA),
        ("training", "cuda"),
        ("python", "3.12"),
        ("glibc", "2.28"),
    ]:
        old = doc[key]
        doc[key] = wrong
        with pytest.raises(bundle.BundleError):
            verify()
        doc[key] = old


def test_only_an_exact_pinned_training_hook_is_accepted(tmp_path, monkeypatch):
    path = tmp_path / DEPENDENCY
    content = b"import something"
    digest = hashlib.sha256(content).hexdigest()
    hook = "exact-fixture.pth"
    monkeypatch.setitem(bundle.STARTUP_HOOKS, DEPENDENCY, (hook, len(content), digest))

    def check(name, data, profile=None):
        with zipfile.ZipFile(path, "w") as z:
            z.writestr(name, data)
        with path.open("rb") as stream:
            return bundle._inspect_archive(stream, False, training_wheel=profile)

    assert check(hook, content, DEPENDENCY) == (len(content), 1)
    for name, data, profile in [
        (hook, content, None),
        (hook, content, "other.whl"),
        (hook, content[::-1], DEPENDENCY),
        (hook, b"x", DEPENDENCY),
        ("sub/" + hook, content, DEPENDENCY),
        ("other.pth", content, DEPENDENCY),
    ]:
        with pytest.raises(bundle.BundleError):
            check(name, data, profile)
