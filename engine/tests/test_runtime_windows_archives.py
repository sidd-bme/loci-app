"""Tests for safe, bounded Windows uv and CPython archive unpacking and base verification."""

from __future__ import annotations

import hashlib
import io
import os
import stat
import struct
import subprocess
import sys
import tarfile
import warnings
import zipfile
from pathlib import Path

import pytest

from loci_engine import runtime_windows_archives as rwa
from loci_engine.runtime_provision_assets import Asset


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _expected_base_digest(files: dict[str, bytes]) -> str:
    digest = hashlib.sha256()
    for rel_posix in sorted(files):
        digest.update(rel_posix.encode("utf-8") + b"\0" + hashlib.sha256(files[rel_posix]).digest())
    return digest.hexdigest()


def _make_zip(
    entries: list[tuple[str, bytes, int, int]],
) -> bytes:
    """Create a zip archive from (name, data, external_attr, flag_bits) tuples."""
    buf = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for name, data, external_attr, _flag_bits in entries:
                info = zipfile.ZipInfo(name)
                info.external_attr = external_attr
                zf.writestr(info, data)
    raw = bytearray(buf.getvalue())
    # ZipFile.writestr clears flag_bits; patch bit 0 (encrypted) directly when requested.
    if any(flag_bits & 0x1 for _, _, _, flag_bits in entries):
        pos = raw.find(b"PK\x03\x04")
        assert pos >= 0
        raw[pos + 6 : pos + 8] = struct.pack("<H", 0x1)
        cd = raw.find(b"PK\x01\x02")
        assert cd >= 0
        raw[cd + 8 : cd + 10] = struct.pack("<H", 0x1)
    return bytes(raw)


def _make_tar_gz(entries: list[tuple[tarfile.TarInfo, bytes | None]]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for info, data in entries:
            if data is not None:
                info.size = len(data)
                tf.addfile(info, io.BytesIO(data))
            else:
                tf.addfile(info)
    return buf.getvalue()


def _tar_reg(name: str, data: bytes) -> tuple[tarfile.TarInfo, bytes]:
    info = tarfile.TarInfo(name)
    info.type = tarfile.REGTYPE
    info.size = len(data)
    return info, data


def _synthetic_fixture(
    monkeypatch: pytest.MonkeyPatch,
    cache: Path,
    *,
    uv_bytes: bytes | None = None,
    uv_exe: bytes = b"MZ-fake-uv-binary",
    python_files: dict[str, bytes] | None = None,
    python_tar_entries: list[tuple[tarfile.TarInfo, bytes | None]] | None = None,
    python_bytes: bytes | None = None,
) -> dict[str, bytes]:
    if python_files is None:
        # Deliberately include mixed case ("B.txt" vs "a.txt") and non-contiguous
        # directory entries ("Lib/a.py", "DLLs/x.dll", "Lib/sub/b.py") to exercise
        # exact POSIX sorting and reopening already-created directories.
        python_files = {
            "LICENSE.txt": b"PSF License\n",
            "python.exe": b"MZ-fake-python-3.12.13",
            "B.txt": b"uppercase sorts before lowercase in UTF-8",
            "a.txt": b"lowercase",
            "Lib/a.py": b"x = 1\n",
            "DLLs/helper.dll": b"MZ-dll",
            "Lib/sub/b.py": b"y = 2\n",
        }

    if uv_bytes is None:
        uv_bytes = _make_zip(
            [
                ("uv.exe", uv_exe, 0, 0),
                ("uvw.exe", b"MZ-uvw", 0, 0),
                ("uvx.exe", b"MZ-uvx", 0, 0),
            ]
        )

    if python_bytes is None:
        entries = (
            python_tar_entries
            if python_tar_entries is not None
            else [_tar_reg(f"python/{rel}", data) for rel, data in python_files.items()]
        )
        python_bytes = _make_tar_gz(entries)

    uv_asset = Asset(
        rwa.UV.name,
        len(uv_bytes),
        _sha256(uv_bytes),
        rwa.UV.url,
    )
    python_asset = Asset(
        rwa.PYTHON.name,
        len(python_bytes),
        _sha256(python_bytes),
        rwa.PYTHON.url,
    )

    cache.mkdir(parents=True, exist_ok=True)
    (cache / uv_asset.name).write_bytes(uv_bytes)
    (cache / python_asset.name).write_bytes(python_bytes)

    monkeypatch.setattr(rwa, "UV", uv_asset)
    monkeypatch.setattr(rwa, "PYTHON", python_asset)
    monkeypatch.setattr(rwa, "UV_BINARY_SHA256", _sha256(uv_exe))
    monkeypatch.setattr(
        rwa,
        "PYTHON_SHA256",
        _sha256(python_files.get("python.exe", b"missing")),
    )
    monkeypatch.setattr(rwa, "BASE_SHA256", _expected_base_digest(python_files))
    return python_files


def test_reviewed_constants_and_lazy_cross_platform_import() -> None:
    assert isinstance(rwa.UV, Asset)
    assert isinstance(rwa.PYTHON, Asset)
    assert rwa.UV.name == "uv-x86_64-pc-windows-msvc.zip"
    assert rwa.UV.size == 23572531
    assert rwa.UV.sha256 == "fe0c7815acf4fc45f8a5eff58ed3cf7ae2e15c3cf1dceadbd10c816ec1690cc1"
    assert rwa.UV.url == (
        "https://github.com/astral-sh/uv/releases/download/0.11.7/uv-x86_64-pc-windows-msvc.zip"
    )
    assert (
        rwa.PYTHON.name
        == "cpython-3.12.13+20260414-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"
    )
    assert rwa.PYTHON.size == 21843913
    assert rwa.PYTHON.sha256 == "d785d2e901a8194dcdb8c23c2b37a46ed84fdc04e87398dc5b832644330de71e"
    assert rwa.PYTHON.url == (
        "https://github.com/astral-sh/python-build-standalone/releases/download/20260414/"
        "cpython-3.12.13%2B20260414-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"
    )
    assert rwa.UV_BINARY_SHA256 == (
        "831730243cf7bbd496ff96353dcdba6f5d4dcbd22576af398130381ab44ac160"
    )
    assert rwa.PYTHON_SHA256 == ("0dfbe445df3da9f94456d4e91d8feda5af587fe3cfb748e4c9fb62544909d385")
    assert rwa.BASE_SHA256 == ("648f443e7c62abda7c6cf8c2127e0e8f4392e4818ffb9492ac5d09778b63437c")
    if os.name != "nt":
        assert "loci_engine.windows_files" not in sys.modules
    source = Path(rwa.__file__).read_text(encoding="utf-8")
    assert "extractall" not in source


def test_unpack_and_verify_synthetic_roundtrip(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache"
    stage = tmp_path / "stage"
    stage.mkdir()
    files = _synthetic_fixture(monkeypatch, cache)

    calls = 0

    def check() -> None:
        nonlocal calls
        calls += 1

    rwa.unpack_windows(cache, stage, check)
    assert calls > 0
    assert sorted(p.name for p in stage.iterdir()) == ["python", "uv.exe"]
    assert (stage / "uv.exe").read_bytes() == b"MZ-fake-uv-binary"
    assert (stage / "python" / "LICENSE.txt").read_bytes() == b"PSF License\n"
    for rel, expected in files.items():
        assert (stage / "python" / rel).read_bytes() == expected
    assert not list((stage / "python").rglob("__pycache__"))

    verify_calls = 0

    def verify_check() -> None:
        nonlocal verify_calls
        verify_calls += 1

    digest = rwa.verify_base(stage / "python", check=verify_check)
    assert digest == rwa.BASE_SHA256 == _expected_base_digest(files)
    assert verify_calls > 0


def test_unpack_rejects_missing_nonempty_or_symlink_stage_without_modifying_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache"
    _synthetic_fixture(monkeypatch, cache)

    with pytest.raises(ValueError):
        rwa.unpack_windows(cache, tmp_path / "missing-stage", lambda: None)

    file_stage = tmp_path / "file-stage"
    file_stage.write_bytes(b"keep")
    with pytest.raises(ValueError):
        rwa.unpack_windows(cache, file_stage, lambda: None)
    assert file_stage.read_bytes() == b"keep"

    nonempty = tmp_path / "existing-runtime"
    nonempty.mkdir()
    marker = nonempty / "keep.txt"
    marker.write_bytes(b"existing-runtime-state")
    with pytest.raises(ValueError, match="empty"):
        rwa.unpack_windows(cache, nonempty, lambda: None)
    assert [p.name for p in nonempty.iterdir()] == ["keep.txt"]
    assert marker.read_bytes() == b"existing-runtime-state"

    if os.name != "nt":
        real_empty = tmp_path / "real-empty"
        real_empty.mkdir()
        link_stage = tmp_path / "link-stage"
        link_stage.symlink_to(real_empty)
        with pytest.raises(ValueError):
            rwa.unpack_windows(cache, link_stage, lambda: None)
        assert not list(real_empty.iterdir())


def test_unpack_rejects_bad_cache_archives_and_links_leaving_stage_empty(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache"
    stage = tmp_path / "stage"
    stage.mkdir()
    _synthetic_fixture(monkeypatch, cache)

    # Flip one byte in cached python archive (same size, bad SHA-256).
    py_path = cache / rwa.PYTHON.name
    orig_py = py_path.read_bytes()
    tampered = bytearray(orig_py)
    tampered[-1] ^= 0xFF
    py_path.write_bytes(bytes(tampered))
    with pytest.raises(ValueError, match="SHA-256"):
        rwa.unpack_windows(cache, stage, lambda: None)
    assert not list(stage.iterdir())

    # Wrong size (truncated).
    py_path.write_bytes(orig_py[:-1])
    with pytest.raises(ValueError, match="size"):
        rwa.unpack_windows(cache, stage, lambda: None)
    assert not list(stage.iterdir())

    # Restore and test hardlink refusal in cache.
    py_path.write_bytes(orig_py)
    alias = tmp_path / "hardlink-alias"
    alias.hardlink_to(py_path)
    try:
        with pytest.raises(ValueError, match="link"):
            rwa.unpack_windows(cache, stage, lambda: None)
        assert not list(stage.iterdir())
    finally:
        alias.unlink()

    # Missing archive.
    py_path.unlink()
    with pytest.raises(ValueError):
        rwa.unpack_windows(cache, stage, lambda: None)
    assert not list(stage.iterdir())

    # Symlink in cache.
    if os.name != "nt":
        outside = tmp_path / "outside.tar.gz"
        outside.write_bytes(orig_py)
        py_path.symlink_to(outside)
        with pytest.raises(ValueError):
            rwa.unpack_windows(cache, stage, lambda: None)
        assert not list(stage.iterdir())


@pytest.mark.parametrize(
    ("entries", "match"),
    [
        ([("uvx.exe", b"x", 0, 0)], "does not contain uv.exe"),
        ([("uv.exe", b"x", 0, 0), ("UV.EXE", b"y", 0, 0)], "case-aliased"),
        ([("uv.exe", b"x", 0, 0), ("uv.exe", b"y", 0, 0)], "Duplicate"),
        ([("sub/uv.exe", b"x", 0, 0)], "canonical|Unsafe"),
        ([("../uv.exe", b"x", 0, 0)], "canonical|Unsafe"),
        ([("dir/", b"", 0, 0), ("uv.exe", b"x", 0, 0)], "directory"),
        (
            [("uv.exe", b"x", (stat.S_IFLNK | 0o777) << 16, 0)],
            "Non-regular",
        ),
        ([("uv.exe", b"x", 0, 0x1)], "Encrypted"),
        ([("CON", b"x", 0, 0), ("uv.exe", b"x", 0, 0)], "canonical"),
        ([("uv.exe", b"x", 0, 0), ("bad\x7fname", b"y", 0, 0)], "Unsafe"),
    ],
)
def test_uv_zip_rejects_unsafe_members(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    entries: list[tuple[str, bytes, int, int]],
    match: str,
) -> None:
    cache = tmp_path / "cache"
    stage = tmp_path / "stage"
    stage.mkdir()
    _synthetic_fixture(monkeypatch, cache, uv_bytes=_make_zip(entries))
    with pytest.raises(ValueError, match=match):
        rwa.unpack_windows(cache, stage, lambda: None)


def test_uv_zip_rejects_corrupt_wrong_binary_hash_and_bounds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache"
    stage = tmp_path / "stage"
    stage.mkdir()

    # Corrupt zip bytes (even with matching outer asset hash).
    _synthetic_fixture(monkeypatch, cache, uv_bytes=b"not-a-zip-file")
    with pytest.raises(ValueError, match="Invalid Windows uv zip"):
        rwa.unpack_windows(cache, stage, lambda: None)

    # Valid zip, mismatched uv.exe SHA-256.
    stage2 = tmp_path / "stage2"
    stage2.mkdir()
    _synthetic_fixture(monkeypatch, cache)
    monkeypatch.setattr(rwa, "UV_BINARY_SHA256", "0" * 64)
    with pytest.raises(ValueError, match="SHA-256"):
        rwa.unpack_windows(cache, stage2, lambda: None)

    # Exceeds UV entry count bound.
    stage3 = tmp_path / "stage3"
    stage3.mkdir()
    many = [("uv.exe", b"MZ-uv", 0, 0)] + [(f"f{i}.txt", b"a", 0, 0) for i in range(40)]
    _synthetic_fixture(monkeypatch, cache, uv_bytes=_make_zip(many), uv_exe=b"MZ-uv")
    with pytest.raises(ValueError, match="member count"):
        rwa.unpack_windows(cache, stage3, lambda: None)

    # Exceeds UV byte bound.
    stage4 = tmp_path / "stage4"
    stage4.mkdir()
    _synthetic_fixture(monkeypatch, cache, uv_exe=b"x" * 64)
    monkeypatch.setattr(rwa, "_MAX_UV_BYTES", 32)
    with pytest.raises(ValueError, match="size exceeds limit"):
        rwa.unpack_windows(cache, stage4, lambda: None)

    # Zip entry with lying smaller declared uncompressed size.
    stage5 = tmp_path / "stage5"
    stage5.mkdir()
    monkeypatch.setattr(rwa, "_MAX_UV_BYTES", 1024 * 1024)
    payload = b"MZ-real-decompressed-payload-larger-than-declared"
    raw = bytearray(_make_zip([("uv.exe", payload, 0, 0)]))
    local = raw.find(b"PK\x03\x04")
    cd = raw.find(b"PK\x01\x02")
    raw[local + 22 : local + 26] = struct.pack("<I", 4)
    raw[cd + 24 : cd + 28] = struct.pack("<I", 4)
    _synthetic_fixture(monkeypatch, cache, uv_bytes=bytes(raw), uv_exe=payload)
    with pytest.raises(ValueError, match="exceeded declared|Failed to read"):
        rwa.unpack_windows(cache, stage5, lambda: None)


def _tar_special(name: str, kind: bytes, linkname: str = "") -> tuple[tarfile.TarInfo, None]:
    info = tarfile.TarInfo(name)
    info.type = kind
    info.linkname = linkname
    return info, None


def _tar_reg_with_linkname(name: str, data: bytes) -> tuple[tarfile.TarInfo, bytes]:
    info = tarfile.TarInfo(name)
    info.type = tarfile.REGTYPE
    info.linkname = "target"
    info.size = len(data)
    return info, data


@pytest.mark.parametrize(
    ("tar_entries", "match"),
    [
        ([_tar_reg("other/python.exe", b"x")], "Unexpected member path"),
        ([_tar_reg("python.exe", b"x")], "Unexpected member path"),
        ([_tar_reg("/python/python.exe", b"x")], "Unexpected member path"),
        ([_tar_reg("python/../escape.txt", b"x")], "canonical"),
        ([_tar_reg("python/Lib\\a.py", b"x")], "Unexpected member path"),
        ([_tar_reg("python/CON", b"x")], "canonical"),
        ([_tar_reg("python/Lib/aux.py", b"x")], "canonical"),
        ([_tar_reg("python/Lib/trailing.", b"x")], "canonical"),
        ([_tar_reg("python/Lib/trailing ", b"x")], "canonical"),
        ([_tar_reg("python/Lib/a:b", b"x")], "canonical"),
        ([_tar_reg("python/Lib/a\x7fb", b"x")], "Unsafe"),
        (
            [
                _tar_reg("python/python.exe", b"x"),
                _tar_special("python/link.py", tarfile.SYMTYPE, "python.exe"),
            ],
            "Non-regular",
        ),
        (
            [
                _tar_reg("python/python.exe", b"x"),
                _tar_special("python/hard.py", tarfile.LNKTYPE, "python/python.exe"),
            ],
            "Non-regular",
        ),
        (
            [
                _tar_special("python/empty", tarfile.DIRTYPE),
                _tar_reg("python/python.exe", b"x"),
            ],
            "Non-regular",
        ),
        (
            [
                _tar_reg("python/python.exe", b"x"),
                _tar_special("python/pipe", tarfile.FIFOTYPE),
            ],
            "Non-regular",
        ),
        ([_tar_reg_with_linkname("python/python.exe", b"x")], "Non-regular"),
        (
            [
                _tar_reg("python/python.exe", b"x"),
                _tar_reg("python/Lib/a.py", b"1"),
                _tar_reg("python/Lib/a.py", b"2"),
            ],
            "duplicate",
        ),
        (
            [
                _tar_reg("python/python.exe", b"x"),
                _tar_reg("python/Lib/a.py", b"1"),
                _tar_reg("python/Lib/A.py", b"2"),
            ],
            "case-aliased",
        ),
        (
            [
                _tar_reg("python/python.exe", b"x"),
                _tar_reg("python/Lib/a.py", b"1"),
                _tar_reg("python/lib/b.py", b"2"),
            ],
            "aliased",
        ),
        (
            [
                _tar_reg("python/python.exe", b"x"),
                _tar_reg("python/Lib", b"1"),
                _tar_reg("python/Lib/a.py", b"2"),
            ],
            "conflicting",
        ),
        (
            [
                _tar_reg("python/python.exe", b"x"),
                _tar_reg("python/Lib/a.py", b"2"),
                _tar_reg("python/Lib", b"1"),
            ],
            "duplicate",
        ),
        ([_tar_reg("python/LICENSE.txt", b"only-license")], "missing python/python.exe"),
    ],
)
def test_python_tar_rejects_unsafe_members(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    tar_entries: list[tuple[tarfile.TarInfo, bytes | None]],
    match: str,
) -> None:
    cache = tmp_path / "cache"
    stage = tmp_path / "stage"
    stage.mkdir()
    _synthetic_fixture(monkeypatch, cache, python_tar_entries=tar_entries)
    with pytest.raises(ValueError, match=match):
        rwa.unpack_windows(cache, stage, lambda: None)


def test_python_tar_rejects_corrupt_and_bounds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache"

    # Corrupt tar.gz bytes.
    stage1 = tmp_path / "s1"
    stage1.mkdir()
    _synthetic_fixture(monkeypatch, cache, python_bytes=b"not-gzip-tar")
    with pytest.raises(ValueError, match="Invalid Windows CPython"):
        rwa.unpack_windows(cache, stage1, lambda: None)

    # Exceeds file count limit.
    stage2 = tmp_path / "s2"
    stage2.mkdir()
    _synthetic_fixture(monkeypatch, cache)
    monkeypatch.setattr(rwa, "_MAX_PYTHON_FILES", 2)
    with pytest.raises(ValueError, match="file count"):
        rwa.unpack_windows(cache, stage2, lambda: None)

    # Exceeds per-file byte limit.
    stage3 = tmp_path / "s3"
    stage3.mkdir()
    _synthetic_fixture(monkeypatch, cache)
    monkeypatch.setattr(rwa, "_MAX_PYTHON_FILES", 100)
    monkeypatch.setattr(rwa, "_MAX_PYTHON_FILE_BYTES", 8)
    with pytest.raises(ValueError, match="Member size exceeds limit"):
        rwa.unpack_windows(cache, stage3, lambda: None)

    # Exceeds total byte limit.
    stage4 = tmp_path / "s4"
    stage4.mkdir()
    _synthetic_fixture(monkeypatch, cache)
    monkeypatch.setattr(rwa, "_MAX_PYTHON_FILE_BYTES", 1024)
    monkeypatch.setattr(rwa, "_MAX_PYTHON_BYTES", 20)
    with pytest.raises(ValueError, match="uncompressed size"):
        rwa.unpack_windows(cache, stage4, lambda: None)

    # Exceeds depth limit.
    stage5 = tmp_path / "s5"
    stage5.mkdir()
    deep = {"python.exe": b"x", "a/b/c/d.py": b"y"}
    _synthetic_fixture(monkeypatch, cache, python_files=deep)
    monkeypatch.setattr(rwa, "_MAX_PYTHON_BYTES", 1024 * 1024)
    monkeypatch.setattr(rwa, "_MAX_TREE_DEPTH", 3)
    with pytest.raises(ValueError, match="depth"):
        rwa.unpack_windows(cache, stage5, lambda: None)


def test_verify_base_rejects_extras_mutations_links_unsafe_names_and_case_aliases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache"
    stage = tmp_path / "stage"
    stage.mkdir()
    files = _synthetic_fixture(monkeypatch, cache)
    rwa.unpack_windows(cache, stage, lambda: None)
    base = stage / "python"
    assert rwa.verify_base(base) == rwa.BASE_SHA256

    # Extra file rejected.
    extra = base / "extra.txt"
    extra.write_bytes(b"unexpected")
    with pytest.raises(ValueError, match="differs"):
        rwa.verify_base(base)
    extra.unlink()

    # Extra bytecode file rejected.
    pycache = base / "Lib" / "__pycache__"
    pycache.mkdir()
    (pycache / "a.cpython-312.pyc").write_bytes(b"pyc")
    with pytest.raises(ValueError, match="differs"):
        rwa.verify_base(base)
    (pycache / "a.cpython-312.pyc").unlink()
    pycache.rmdir()

    # Extra empty directory rejected.
    empty_dir = base / "empty"
    empty_dir.mkdir()
    with pytest.raises(ValueError, match="empty directory"):
        rwa.verify_base(base)
    empty_dir.rmdir()

    # Missing LICENSE.txt rejected.
    lic = base / "LICENSE.txt"
    lic.unlink()
    with pytest.raises(ValueError, match="differs"):
        rwa.verify_base(base)
    lic.write_bytes(files["LICENSE.txt"])

    # Modified python.exe rejected specifically on python.exe digest even if BASE_SHA256 matched.
    py_exe = base / "python.exe"
    py_exe.write_bytes(b"tampered-python-exe")
    tampered_files = dict(files)
    tampered_files["python.exe"] = b"tampered-python-exe"
    with monkeypatch.context() as mp:
        mp.setattr(rwa, "BASE_SHA256", _expected_base_digest(tampered_files))
        with pytest.raises(ValueError, match="python.exe"):
            rwa.verify_base(base)
    py_exe.write_bytes(files["python.exe"])

    # Hardlinked file inside base rejected.
    outside_hard = tmp_path / "hard-target"
    outside_hard.hardlink_to(base / "a.txt")
    try:
        with pytest.raises(ValueError, match="hard-linked|link"):
            rwa.verify_base(base)
    finally:
        outside_hard.unlink()

    # Duplicate case alias rejected (works on both case-sensitive and case-insensitive FS).
    real_list = rwa._list_dir_names
    with monkeypatch.context() as mp:
        mp.setattr(
            rwa,
            "_list_dir_names",
            lambda p, fd: (
                ["a.txt", "A.txt"]
                if os.path.samestat(os.fstat(fd), base.stat())
                else real_list(p, fd)
            ),
        )
        with pytest.raises(ValueError, match="case-aliased"):
            rwa.verify_base(base)

    # Missing base / file base rejected.
    with pytest.raises(ValueError):
        rwa.verify_base(tmp_path / "does-not-exist")
    with pytest.raises(ValueError):
        rwa.verify_base(base / "python.exe")

    if os.name != "nt":
        # Symlink root rejected.
        link_base = tmp_path / "link-base"
        link_base.symlink_to(base)
        with pytest.raises(ValueError):
            rwa.verify_base(link_base)
        link_base.unlink()

        # Symlink file inside base rejected.
        sym_file = base / "sym.txt"
        sym_file.symlink_to(base / "a.txt")
        with pytest.raises(ValueError, match="symbolic link"):
            rwa.verify_base(base)
        sym_file.unlink()

        # Symlink directory pointing outside base rejected.
        ext_dir = tmp_path / "external"
        ext_dir.mkdir()
        (ext_dir / "secret.txt").write_bytes(b"secret")
        sym_dir = base / "ext"
        sym_dir.symlink_to(ext_dir)
        with pytest.raises(ValueError, match="symbolic link"):
            rwa.verify_base(base)
        sym_dir.unlink()

        # FIFO inside base rejected.
        fifo = base / "pipe"
        os.mkfifo(fifo)
        with pytest.raises(ValueError, match="unsupported entry"):
            rwa.verify_base(base)
        fifo.unlink()

        # Unsafe Windows name inside POSIX base rejected.
        bad_name = base / "CON"
        bad_name.write_bytes(b"reserved")
        with pytest.raises(ValueError, match="canonical"):
            rwa.verify_base(base)
        bad_name.unlink()

    # Original tree still verifies cleanly.
    assert rwa.verify_base(base) == rwa.BASE_SHA256


@pytest.mark.parametrize("exc_type", [InterruptedError, TimeoutError])
def test_cancellation_and_timeout_propagate_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, exc_type: type[BaseException]
) -> None:
    cache = tmp_path / "cache"
    stage = tmp_path / "stage"
    stage.mkdir()
    _synthetic_fixture(monkeypatch, cache)

    count = 0

    def cancel_mid_unpack() -> None:
        nonlocal count
        count += 1
        if count >= 4:
            raise exc_type("stopped")

    with pytest.raises(exc_type, match="stopped"):
        rwa.unpack_windows(cache, stage, cancel_mid_unpack)

    stage2 = tmp_path / "stage2"
    stage2.mkdir()
    rwa.unpack_windows(cache, stage2, lambda: None)

    vcount = 0

    def cancel_mid_verify() -> None:
        nonlocal vcount
        vcount += 1
        if vcount >= 3:
            raise exc_type("stopped-verify")

    with pytest.raises(exc_type, match="stopped-verify"):
        rwa.verify_base(stage2 / "python", check=cancel_mid_verify)


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows NTFS ACLs and junctions")
def test_windows_ntfs_acl_and_junction_rejection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache"
    _synthetic_fixture(monkeypatch, cache)

    shared = tmp_path / "shared-stage"
    shared.mkdir()
    subprocess.run(["icacls", str(shared), "/grant", "*S-1-1-0:(W)"], check=True)
    with pytest.raises(ValueError, match="privately writable"):
        rwa.unpack_windows(cache, shared, lambda: None)

    real_stage = tmp_path / "real-stage"
    real_stage.mkdir()
    junction = tmp_path / "stage-junction"
    subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(junction), str(real_stage)], check=True)
    try:
        with pytest.raises((ValueError, OSError)):
            rwa.unpack_windows(cache, junction, lambda: None)
    finally:
        junction.rmdir()


@pytest.mark.parametrize("stop", ["cancel", "open", "consumer", "success"])
def test_pinned_entries_bound_parallelism_and_drain_all_handles(tmp_path, monkeypatch, stop):
    import threading
    from concurrent.futures import ThreadPoolExecutor
    from contextlib import closing

    total = 19
    names = [f"test_{i:02}.bin" for i in range(total)]
    for name in names:
        (tmp_path / name).write_bytes(name.encode())
    opened = []
    visited = []
    guard = threading.Barrier(rwa._OPEN_AHEAD, timeout=10)
    consumer = threading.get_ident()
    real = rwa._open_tree_entry

    def observe(path, parent_fd, name, root_dev):
        assert threading.get_ident() != consumer
        if name in names[: rwa._OPEN_AHEAD]:
            guard.wait()
        if name == names[1] and stop == "open":
            raise ValueError("failed open")
        fd, info = real(path, parent_fd, name, root_dev)
        opened.append(fd)
        return fd, info

    def check():
        assert threading.get_ident() == consumer
        if stop == "cancel" and visited:
            raise InterruptedError("cancelled")

    monkeypatch.setattr(rwa, "_open_tree_entry", observe)

    def verify():
        with (
            rwa._pin_directory(tmp_path) as (fd, path, dev, _),
            ThreadPoolExecutor(max_workers=rwa._OPEN_AHEAD) as pool,
            closing(rwa._pinned_entries(pool, path, fd, names, dev, check)) as entries,
        ):
            for name, (held, stat_result) in entries:
                with os.fdopen(held, "rb") as stream:
                    visited.append(name)
                    assert os.path.samestat(stat_result, (tmp_path / name).stat())
                    assert stream.read() == name.encode()
                    if stop == "consumer":
                        raise RuntimeError("bad hash")

    if stop == "success":
        verify()
        assert visited == names
    else:
        error, message = {
            "open": (ValueError, "failed open"),
            "consumer": (RuntimeError, "bad hash"),
            "cancel": (InterruptedError, "cancelled"),
        }[stop]
        with pytest.raises(error, match=message):
            verify()
        assert visited == names[:1]
        assert len(opened) <= rwa._OPEN_AHEAD
    for descriptor in set(opened):
        with pytest.raises(OSError):
            os.fstat(descriptor)


def test_parallel_directory_opening_keeps_exact_tree_hash_and_full_validation(
    tmp_path, monkeypatch
):
    from concurrent.futures import ThreadPoolExecutor

    files = {f"group-{i % 3}/sample-{i}.py": f"n = {i}".encode() for i in range(43)}
    for name, data in files.items():
        path = tmp_path / name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(data)
    digest = _expected_base_digest(files)
    # Exercise the Windows scheduling path even on a POSIX development host.
    monkeypatch.setattr(rwa, "_verification_pool", lambda: ThreadPoolExecutor(rwa._OPEN_AHEAD))
    assert rwa.site_digest(tmp_path) == digest
    target = tmp_path / "group-1/sample-1.py"
    target.write_bytes(b"n = 2")
    assert rwa.site_digest(tmp_path) != digest
    (tmp_path / "alias.py").hardlink_to(target)
    with pytest.raises(ValueError, match="hard-linked|single-link"):
        rwa.site_digest(tmp_path)
