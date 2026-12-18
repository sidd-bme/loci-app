"""Comprehensive tests for bounded, data-only safetensors I/O."""

from __future__ import annotations

import ast
import builtins
import hashlib
import json
import os
import stat
import struct
import subprocess
import sys
import tempfile
from collections.abc import Iterator, Mapping
from pathlib import Path

import numpy as np
import pytest

from loci_engine import training_tensors as tt
from loci_engine.training_tensors import (
    DEFAULT_MAX_BYTES,
    MAX_HEADER_BYTES,
    MAX_TENSOR_COUNT,
    MAX_TENSOR_DIMS,
    TrainingTensorError,
    read_tensors,
    write_tensors,
)


@pytest.fixture(autouse=True)
def forbid_torch_and_pickle(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ensure tensor I/O never imports Torch or pickle."""

    original_import = builtins.__import__

    def guarded_import(name: str, *args: object, **kwargs: object) -> object:
        root = name.split(".", 1)[0]
        if root in {"torch", "pickle", "_pickle"}:
            raise AssertionError(f"training_tensors must never import {name!r}")
        return original_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", guarded_import)


def test_standalone_io_has_no_torch_dependency(tmp_path: Path):
    # This suite also runs alongside real torch-based fitting tests. Check
    # import isolation in a fresh process with exactly the source under test.
    script = """
import sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import numpy as np
assert 'torch' not in sys.modules
from loci_engine.training_tensors import read_tensors,write_tensors
p=Path(sys.argv[2])/'example.safetensors'
sha=write_tensors(p,{'x':np.ones((2,2),np.float32)},metadata={})
assert read_tensors(p,sha256=sha)[0]['x'].sum()==4
assert 'torch' not in sys.modules
"""
    subprocess.run(
        [
            sys.executable,
            "-I",
            "-B",
            "-c",
            script,
            str(Path(tt.__file__).parents[1]),
            str(tmp_path),
        ],
        check=True,
    )


def _build_raw_safetensors(header_bytes: bytes, payload: bytes) -> tuple[bytes, str]:
    blob = struct.pack("<Q", len(header_bytes)) + header_bytes + payload
    return blob, hashlib.sha256(blob).hexdigest()


def _write_raw(path: Path, header_bytes: bytes, payload: bytes) -> str:
    blob, digest = _build_raw_safetensors(header_bytes, payload)
    path.write_bytes(blob)
    return digest


def _write_raw_blob(path: Path, blob: bytes) -> str:
    path.write_bytes(blob)
    return hashlib.sha256(blob).hexdigest()


def _simple_tensors() -> dict[str, np.ndarray]:
    return {
        "encoder.block0.conv1.weight": np.array([[1.25, -2.5], [0.0, 3.5]], dtype=np.float32),
        "optimizer/adam/step": np.array(42, dtype=np.int64),
    }


def test_module_imports_contain_no_torch_or_pickle() -> None:
    source = Path(tt.__file__).read_text(encoding="utf-8")
    tree = ast.parse(source)
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".", 1)[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module.split(".", 1)[0])
    assert not (imported & {"torch", "pickle", "_pickle", "safetensors"})


def test_full_roundtrip_all_dtypes_scalars_names_and_metadata(tmp_path: Path) -> None:
    tensors = {
        "encoder.stage0.conv1.weight": np.arange(24, dtype=np.float32).reshape(2, 3, 2, 2) / 7.0,
        "encoder.stage0.norm.scale": np.array([-0.0, 0.0, 1.5, -1e-12, 1e12], dtype=np.float64),
        "optimizer/adam/step": np.array(123456789, dtype=np.int64),
        "optimizer/adam/m/encoder.stage0.conv1.weight": np.array([[-100, 0, 100]], dtype=np.int32),
        "mask/lut_0": np.array([0, 1, 127, 255], dtype=np.uint8),
        "scalar/f32": np.array(-0.0, dtype=np.float32),
        "scalar/f64": np.array(3.141592653589793, dtype=np.float64),
        "scalar/i32": np.array(-(2**31), dtype=np.int32),
        "scalar/u8": np.array(255, dtype=np.uint8),
        "high_rank/tensor-8d": np.ones((1, 2, 1, 1, 1, 1, 1, 3), dtype=np.float32),
    }
    metadata = {
        "format": "loci-training-v1",
        "architecture": "compact-residual-unet",
        "units": "µm · α-tubulin",
        "empty_note": "",
    }
    out = tmp_path / "checkpoint.safetensors"
    digest = write_tensors(out, tensors, metadata=metadata)

    assert len(digest) == 64
    assert digest == digest.lower()
    assert digest == hashlib.sha256(out.read_bytes()).hexdigest()
    if os.name == "posix":
        assert stat.S_IMODE(out.stat().st_mode) == 0o600

    loaded, loaded_meta = read_tensors(out, sha256=digest)
    assert loaded_meta == metadata
    assert set(loaded.keys()) == set(tensors.keys())

    for name, expected in tensors.items():
        actual = loaded[name]
        assert actual.shape == expected.shape
        assert actual.dtype == expected.dtype
        assert actual.flags.c_contiguous
        assert actual.flags.owndata
        assert actual.flags.writeable
        np.testing.assert_array_equal(actual, expected)

    # Confirm signed zero bit pattern is preserved for float scalars and vectors.
    assert np.signbit(loaded["scalar/f32"]).item() is True
    assert np.signbit(loaded["encoder.stage0.norm.scale"][0]).item() is True
    assert np.signbit(loaded["encoder.stage0.norm.scale"][1]).item() is False
    assert loaded["optimizer/adam/step"].shape == ()
    assert loaded["optimizer/adam/step"].dtype == np.int64
    assert loaded["optimizer/adam/step"].item() == 123456789


def test_checkpoint_survives_creation_and_change_time_difference(tmp_path: Path) -> None:
    # NTFS rename updates ChangeTime without resetting CreationTime.
    staged = tmp_path / "staged.safetensors"
    final = tmp_path / "retained.safetensors"
    arr = np.arange(10, dtype=np.int64)
    sha = write_tensors(staged, {"step": arr}, metadata={})
    staged.rename(final)
    np.testing.assert_array_equal(read_tensors(final, sha256=sha)[0]["step"], arr)


def test_windows_clock_comparison_keeps_both_views_and_all_stable_fields(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(tt, "sys", SimpleNamespace(platform="win32"))
    fields = dict(
        st_dev=1,
        st_ino=9,
        st_mode=stat.S_IFREG | 0o600,
        st_size=100,
        st_mtime_ns=7,
        st_ctime_ns=4,
        st_birthtime_ns=4,
        st_nlink=1,
    )
    path = SimpleNamespace(**fields)
    descriptor = SimpleNamespace(**{**fields, "st_ctime_ns": 9})

    def key(st):
        return tt._file_identity(st, cross_view=True)

    assert key(path) == key(descriptor)
    assert tt._file_identity(path) != tt._file_identity(descriptor)
    for k in fields.keys() - {"st_ctime_ns"}:
        changed = SimpleNamespace(**{**vars(descriptor), k: fields[k] + 1})
        assert key(path) != key(changed)
    # A Windows descriptor change after the opening check remains detectable.
    assert tt._file_identity(descriptor) != tt._file_identity(
        SimpleNamespace(**{**vars(descriptor), "st_ctime_ns": 10})
    )
    monkeypatch.setattr(tt, "sys", SimpleNamespace(platform="darwin"))
    assert key(path) != key(descriptor)


def test_non_contiguous_big_endian_and_readonly_inputs_roundtrip(tmp_path: Path) -> None:
    base = np.arange(12, dtype=np.float32).reshape(3, 4)
    fortran = np.asfortranarray(base)
    transposed = base.T
    reversed_slice = base[::-1, ::2]
    big_endian_f64 = np.array([1.25, -3.5], dtype=">f8")
    big_endian_i64 = np.array(9876543210, dtype=">i8")
    readonly = base.copy()
    readonly.flags.writeable = False

    tensors = {
        "fortran": fortran,
        "transposed": transposed,
        "reversed_slice": reversed_slice,
        "big_endian_f64": big_endian_f64,
        "big_endian_i64": big_endian_i64,
        "readonly": readonly,
    }
    out = tmp_path / "views.safetensors"
    digest = write_tensors(out, tensors, metadata={})
    loaded, loaded_meta = read_tensors(out, sha256=digest)

    assert loaded_meta == {}
    for name, expected in tensors.items():
        actual = loaded[name]
        assert actual.shape == expected.shape
        assert actual.dtype.kind == expected.dtype.kind
        assert actual.dtype.itemsize == expected.dtype.itemsize
        assert actual.flags.c_contiguous
        np.testing.assert_array_equal(actual, expected)


def test_deterministic_serialization_and_independent_wire_parse(tmp_path: Path) -> None:
    t1 = {
        "b/weight": np.array([[1.0, 2.0], [3.0, 4.0]], dtype=np.float32),
        "a.step": np.array(7, dtype=np.int64),
    }
    t2 = {
        "a.step": np.array(7, dtype=np.int64),
        "b/weight": np.array([[1.0, 2.0], [3.0, 4.0]], dtype=np.float32),
    }
    p1 = tmp_path / "first.safetensors"
    p2 = tmp_path / "second.safetensors"
    d1 = write_tensors(p1, t1, metadata={"z": "1", "a": "2"})
    d2 = write_tensors(p2, t2, metadata={"a": "2", "z": "1"})

    raw1 = p1.read_bytes()
    raw2 = p2.read_bytes()
    assert d1 == d2
    assert raw1 == raw2

    # Independently parse the emitted safetensors wire format.
    (header_len,) = struct.unpack("<Q", raw1[:8])
    assert header_len % 8 == 0
    header_bytes = raw1[8 : 8 + header_len]
    assert header_bytes.startswith(b"{")
    assert header_bytes.rstrip(b" ").endswith(b"}")
    header = json.loads(header_bytes.decode("utf-8"))
    assert header["__metadata__"] == {"a": "2", "z": "1"}
    assert header["a.step"] == {"dtype": "I64", "shape": [], "data_offsets": [0, 8]}
    assert header["b/weight"] == {"dtype": "F32", "shape": [2, 2], "data_offsets": [8, 24]}
    payload = raw1[8 + header_len :]
    assert len(payload) == 24
    assert struct.unpack("<q", payload[0:8]) == (7,)
    assert struct.unpack("<4f", payload[8:24]) == (1.0, 2.0, 3.0, 4.0)


def test_empty_metadata_omits_metadata_key_on_wire(tmp_path: Path) -> None:
    out = tmp_path / "nometa.safetensors"
    digest = write_tensors(out, {"step": np.array(1, dtype=np.int64)}, metadata={})
    raw = out.read_bytes()
    (header_len,) = struct.unpack("<Q", raw[:8])
    header = json.loads(raw[8 : 8 + header_len].decode("utf-8"))
    assert "__metadata__" not in header
    loaded, meta = read_tensors(out, sha256=digest)
    assert meta == {}
    assert loaded["step"].shape == ()
    assert loaded["step"].item() == 1


def test_independently_generated_canonical_safetensors_fixtures(tmp_path: Path) -> None:
    """Verify exact interoperability with independently constructed safetensors bytes."""

    # Fixture 1: 8-byte space-padded JSON, __metadata__ placed last, JSON tensor keys
    # intentionally out of offset order while data_offsets cleanly tile [0, data_len].
    w_bytes = struct.pack("<6f", -1.5, 0.25, 2.0, 3.5, -4.0, 8.125)
    step_bytes = struct.pack("<q", 99)
    scale_bytes = struct.pack("<2d", 0.001, -2.75)
    idx_bytes = struct.pack("<3i", -5, 0, 7)
    flags_bytes = bytes([0, 42, 255])

    # Layout in data buffer:
    # [0, 8)   -> optimizer/adam/step (I64 scalar)
    # [8, 32)  -> net.conv0.weight (F32 [2, 3])
    # [32, 48) -> net.scale (F64 [2])
    # [48, 60) -> net/indices (I32 [3])
    # [60, 63) -> mask.flags (U8 [3])
    payload = step_bytes + w_bytes + scale_bytes + idx_bytes + flags_bytes
    header_obj = {
        "net.conv0.weight": {"dtype": "F32", "shape": [2, 3], "data_offsets": [8, 32]},
        "mask.flags": {"dtype": "U8", "shape": [3], "data_offsets": [60, 63]},
        "net.scale": {"dtype": "F64", "shape": [2], "data_offsets": [32, 48]},
        "optimizer/adam/step": {"dtype": "I64", "shape": [], "data_offsets": [0, 8]},
        "net/indices": {"dtype": "I32", "shape": [3], "data_offsets": [48, 60]},
        "__metadata__": {"format": "loci", "origin": "independent-fixture"},
    }
    raw_json = json.dumps(header_obj, separators=(",", ":")).encode("utf-8")
    pad = (-len(raw_json)) % 8
    header_bytes = raw_json + (b" " * pad)
    fixture_path = tmp_path / "canonical_padded.safetensors"
    digest = _write_raw(fixture_path, header_bytes, payload)

    loaded, meta = read_tensors(fixture_path, sha256=digest)
    assert meta == {"format": "loci", "origin": "independent-fixture"}
    assert loaded["optimizer/adam/step"].shape == ()
    assert loaded["optimizer/adam/step"].dtype == np.int64
    assert loaded["optimizer/adam/step"].item() == 99
    np.testing.assert_array_equal(
        loaded["net.conv0.weight"],
        np.array([[-1.5, 0.25, 2.0], [3.5, -4.0, 8.125]], dtype=np.float32),
    )
    np.testing.assert_array_equal(
        loaded["net.scale"],
        np.array([0.001, -2.75], dtype=np.float64),
    )
    np.testing.assert_array_equal(loaded["net/indices"], np.array([-5, 0, 7], dtype=np.int32))
    np.testing.assert_array_equal(loaded["mask.flags"], np.array([0, 42, 255], dtype=np.uint8))

    # Fixture 2: Unpadded JSON header (len % 8 != 0) with no __metadata__ key.
    unpadded_json = json.dumps(
        {"w": {"dtype": "F32", "shape": [1], "data_offsets": [0, 4]}},
        separators=(",", ":"),
    ).encode("utf-8")
    assert len(unpadded_json) % 8 != 0
    unpadded_path = tmp_path / "canonical_unpadded.safetensors"
    unpadded_digest = _write_raw(unpadded_path, unpadded_json, struct.pack("<f", 6.25))
    loaded2, meta2 = read_tensors(unpadded_path, sha256=unpadded_digest)
    assert meta2 == {}
    np.testing.assert_array_equal(loaded2["w"], np.array([6.25], dtype=np.float32))

    # Fixture 3: Explicit empty __metadata__ object.
    empty_meta_json = json.dumps(
        {
            "__metadata__": {},
            "s": {"dtype": "U8", "shape": [], "data_offsets": [0, 1]},
        },
        separators=(",", ":"),
    ).encode("utf-8")
    empty_meta_path = tmp_path / "canonical_empty_meta.safetensors"
    empty_meta_digest = _write_raw(empty_meta_path, empty_meta_json, b"\x07")
    loaded3, meta3 = read_tensors(empty_meta_path, sha256=empty_meta_digest)
    assert meta3 == {}
    assert loaded3["s"].shape == ()
    assert loaded3["s"].dtype == np.uint8
    assert loaded3["s"].item() == 7


def test_chunked_streaming_roundtrip(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tt, "_CHUNK_BYTES", 13)
    tensors = {
        "a.weight": np.arange(37, dtype=np.float32),
        "b/step": np.array(555, dtype=np.int64),
        "c.mask": np.arange(29, dtype=np.uint8),
    }
    out = tmp_path / "chunked.safetensors"
    digest = write_tensors(out, tensors, metadata={"chunk": "13"})
    loaded, meta = read_tensors(out, sha256=digest)
    assert meta == {"chunk": "13"}
    for name, expected in tensors.items():
        np.testing.assert_array_equal(loaded[name], expected)


def test_relative_path_and_darwin_var_tempdir_work(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    rel = Path("relative.safetensors")
    digest = write_tensors(rel, _simple_tensors(), metadata={"mode": "relative"})
    loaded, meta = read_tensors(rel, sha256=digest)
    assert meta == {"mode": "relative"}
    assert loaded["optimizer/adam/step"].item() == 42

    # Exercise un-resolved tempfile.mkdtemp() (which uses /var -> private/var on macOS).
    raw_dir = Path(tempfile.mkdtemp())
    try:
        out = raw_dir / "temp.safetensors"
        d2 = write_tensors(out, _simple_tensors(), metadata={})
        loaded2, _ = read_tensors(out, sha256=d2)
        assert loaded2["optimizer/adam/step"].item() == 42
    finally:
        for child in raw_dir.iterdir():
            child.unlink()
        raw_dir.rmdir()


@pytest.mark.parametrize(
    "bad_sha",
    [
        "",
        "0" * 63,
        "0" * 65,
        "A" * 64,
        "0" * 63 + "A",
        "g" * 64,
        "sha256:" + "0" * 64,
        None,
        123,
        b"0" * 64,
    ],
)
def test_read_rejects_invalid_sha256_argument(tmp_path: Path, bad_sha: object) -> None:
    out = tmp_path / "valid.safetensors"
    write_tensors(out, _simple_tensors(), metadata={})
    with pytest.raises(TrainingTensorError, match="lowercase hexadecimal"):
        read_tensors(out, sha256=bad_sha)  # type: ignore[arg-type]


def test_read_rejects_uppercase_valid_digest(tmp_path: Path) -> None:
    out = tmp_path / "valid.safetensors"
    digest = write_tensors(out, _simple_tensors(), metadata={})
    upper = digest.upper()
    if upper == digest:
        pytest.skip("digest contains no alphabetic hex digits")
    with pytest.raises(TrainingTensorError, match="lowercase hexadecimal"):
        read_tensors(out, sha256=upper)


def test_corruption_detection_across_all_regions(tmp_path: Path) -> None:
    src = tmp_path / "clean.safetensors"
    digest = write_tensors(src, _simple_tensors(), metadata={"k": "v"})
    original = src.read_bytes()
    (header_len,) = struct.unpack("<Q", original[:8])
    data_start = 8 + header_len

    # 1. Flip a bit in the 8-byte header length prefix.
    corrupt_len = bytearray(original)
    corrupt_len[0] ^= 0x01
    p_len = tmp_path / "corrupt_len.safetensors"
    p_len.write_bytes(bytes(corrupt_len))
    with pytest.raises(TrainingTensorError, match="SHA-256"):
        read_tensors(p_len, sha256=digest)

    # 2. Flip a bit in the JSON header.
    corrupt_hdr = bytearray(original)
    corrupt_hdr[10] ^= 0x01
    p_hdr = tmp_path / "corrupt_hdr.safetensors"
    p_hdr.write_bytes(bytes(corrupt_hdr))
    with pytest.raises(TrainingTensorError, match="SHA-256"):
        read_tensors(p_hdr, sha256=digest)

    # 3. Flip a bit in the tensor payload.
    corrupt_data = bytearray(original)
    corrupt_data[data_start] ^= 0x80
    p_data = tmp_path / "corrupt_data.safetensors"
    p_data.write_bytes(bytes(corrupt_data))
    with pytest.raises(TrainingTensorError, match="SHA-256"):
        read_tensors(p_data, sha256=digest)

    # 4. Corrupt float bytes into a NaN bit pattern -> must report SHA-256 mismatch, not NaN.
    corrupt_nan = bytearray(original)
    corrupt_nan[data_start : data_start + 4] = struct.pack("<f", float("nan"))
    p_nan = tmp_path / "corrupt_nan.safetensors"
    p_nan.write_bytes(bytes(corrupt_nan))
    with pytest.raises(TrainingTensorError, match="SHA-256"):
        read_tensors(p_nan, sha256=digest)

    # 5. Truncated to < 8 bytes with original digest.
    p_trunc_short = tmp_path / "trunc_short.safetensors"
    p_trunc_short.write_bytes(original[:4])
    with pytest.raises(TrainingTensorError, match="SHA-256"):
        read_tensors(p_trunc_short, sha256=digest)

    # 6. Truncated mid-payload with original digest.
    p_trunc_mid = tmp_path / "trunc_mid.safetensors"
    p_trunc_mid.write_bytes(original[:-1])
    with pytest.raises(TrainingTensorError, match="SHA-256"):
        read_tensors(p_trunc_mid, sha256=digest)

    # 7. Appended trailing byte with original digest.
    p_append = tmp_path / "append.safetensors"
    p_append.write_bytes(original + b"\x00")
    with pytest.raises(TrainingTensorError, match="SHA-256"):
        read_tensors(p_append, sha256=digest)


def test_write_refuses_overwrite_and_leaves_no_temp_files(tmp_path: Path) -> None:
    out = tmp_path / "existing.safetensors"
    first_digest = write_tensors(out, {"a": np.array([1.0], dtype=np.float32)}, metadata={})
    original_bytes = out.read_bytes()

    with pytest.raises(FileExistsError):
        write_tensors(out, {"a": np.array([2.0], dtype=np.float32)}, metadata={})

    assert out.read_bytes() == original_bytes
    assert hashlib.sha256(out.read_bytes()).hexdigest() == first_digest
    assert [p.name for p in tmp_path.iterdir()] == ["existing.safetensors"]


def test_write_refuses_directory_and_symlinks(tmp_path: Path) -> None:
    # Existing directory at target.
    subdir = tmp_path / "target_dir"
    subdir.mkdir()
    with pytest.raises(FileExistsError):
        write_tensors(subdir, _simple_tensors(), metadata={})

    if os.name == "nt":
        import _winapi

        link = tmp_path / "link"
        _winapi.CreateJunction(str(subdir), str(link))
        with pytest.raises((TrainingTensorError, OSError)):
            write_tensors(link / "out.safetensors", _simple_tensors(), metadata={})
        assert not list(subdir.iterdir())
        return

    # Existing symlink to real file.
    victim = tmp_path / "victim.safetensors"
    victim.write_bytes(b"keep-me")
    link_to_file = tmp_path / "link_to_file.safetensors"
    link_to_file.symlink_to(victim)
    with pytest.raises(TrainingTensorError, match="symbolic link"):
        write_tensors(link_to_file, _simple_tensors(), metadata={})
    assert victim.read_bytes() == b"keep-me"

    # Dangling symlink at target.
    missing_target = tmp_path / "never_created.safetensors"
    dangling = tmp_path / "dangling.safetensors"
    dangling.symlink_to(missing_target)
    with pytest.raises(TrainingTensorError, match="symbolic link"):
        write_tensors(dangling, _simple_tensors(), metadata={})
    assert not missing_target.exists()

    # Symlinked parent directory and symlinked ancestor directory.
    real_dir = tmp_path / "real_dir"
    nested = real_dir / "nested"
    nested.mkdir(parents=True)
    link_dir = tmp_path / "link_dir"
    link_dir.symlink_to(real_dir)

    with pytest.raises(TrainingTensorError, match="symbolic link"):
        write_tensors(link_dir / "out.safetensors", _simple_tensors(), metadata={})
    with pytest.raises(TrainingTensorError, match="symbolic link"):
        write_tensors(link_dir / "nested" / "out.safetensors", _simple_tensors(), metadata={})
    assert list(nested.iterdir()) == []


def test_write_concurrent_creation_race_refuses_replacement(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If another file or symlink appears before atomic publish, refuse replacement."""

    kinds = ("file", "hardlink") if os.name == "nt" else ("file", "symlink")
    for race_kind in kinds:
        target = tmp_path / f"race_{race_kind}.safetensors"
        api, hook = (os, "fsync") if os.name == "nt" else (tt, "_fsync_fd")
        real_fsync = getattr(api, hook)
        injected = False

        def inject_racer(
            fd: int,
            *,
            _fsync=real_fsync,
            _target: Path = target,
            _kind: str = race_kind,
        ) -> None:
            nonlocal injected
            _fsync(fd)
            if not injected:
                injected = True
                if _kind == "file":
                    _target.write_bytes(b"intervening-file")
                elif _kind == "hardlink":
                    _target.hardlink_to(tmp_path / "race_file.safetensors")
                else:
                    _target.symlink_to(tmp_path / "nonexistent-target")

        monkeypatch.setattr(api, hook, inject_racer)
        try:
            with pytest.raises(FileExistsError):
                write_tensors(target, _simple_tensors(), metadata={})
        except PermissionError as error:
            # NTFS can exclude the racing hard-link creation itself while
            # the parent is held. Repeat with that alias already present.
            if race_kind != "hardlink" or error.winerror != 32 or not injected:
                raise
            assert not target.exists()
            target.hardlink_to(tmp_path / "race_file.safetensors")
            with pytest.raises((FileExistsError, TrainingTensorError)):
                write_tensors(target, _simple_tensors(), metadata={})
        monkeypatch.setattr(api, hook, real_fsync)
        assert injected

        if race_kind == "file":
            assert target.read_bytes() == b"intervening-file"
        elif race_kind == "hardlink":
            assert target.samefile(tmp_path / "race_file.safetensors")
            assert target.read_bytes() == b"intervening-file"
        else:
            assert target.is_symlink()
            assert not (tmp_path / "nonexistent-target").exists()

        # Verify temporary staging file was cleaned up.
        assert not list(tmp_path.glob(".loci-tensors-*.tmp"))
        assert not list(tmp_path.glob(".loci-*.part"))


def test_read_rejects_symlinks_hardlinks_directories_and_fifos(tmp_path: Path) -> None:
    real_dir = tmp_path / "real"
    nested = real_dir / "nested"
    nested.mkdir(parents=True)
    valid = nested / "weights.safetensors"
    digest = write_tensors(valid, _simple_tensors(), metadata={})

    if os.name == "nt":
        import _winapi

        link_dir = tmp_path / "link_dir"
        _winapi.CreateJunction(str(real_dir), str(link_dir))
        with pytest.raises((TrainingTensorError, OSError)):
            read_tensors(link_dir / "nested" / "weights.safetensors", sha256=digest)
    else:
        # Symlink to valid file.
        sym = tmp_path / "sym.safetensors"
        sym.symlink_to(valid)
        with pytest.raises(TrainingTensorError, match="symbolic link"):
            read_tensors(sym, sha256=digest)

        # Dangling symlink.
        dangling = tmp_path / "dangling.safetensors"
        dangling.symlink_to(tmp_path / "missing.safetensors")
        with pytest.raises(TrainingTensorError, match="symbolic link"):
            read_tensors(dangling, sha256=digest)

        # Symlinked parent / ancestor directory.
        link_dir = tmp_path / "link_dir"
        link_dir.symlink_to(real_dir)
        with pytest.raises(TrainingTensorError, match="symbolic link"):
            read_tensors(link_dir / "nested" / "weights.safetensors", sha256=digest)

    # Hard-linked file (st_nlink == 2).
    hard = tmp_path / "hard.safetensors"
    os.link(valid, hard)
    try:
        with pytest.raises(TrainingTensorError, match="hard-linked"):
            read_tensors(valid, sha256=digest)
        with pytest.raises(TrainingTensorError, match="hard-linked"):
            read_tensors(hard, sha256=digest)
    finally:
        hard.unlink()

    # Once hard link is removed, original reads cleanly again.
    loaded, _ = read_tensors(valid, sha256=digest)
    assert loaded["optimizer/adam/step"].item() == 42

    # Directory path rejected.
    with pytest.raises(TrainingTensorError, match="regular file"):
        read_tensors(nested, sha256=digest)

    # FIFO rejected without hanging.
    if hasattr(os, "mkfifo"):
        fifo = tmp_path / "pipe.safetensors"
        os.mkfifo(fifo)
        with pytest.raises(TrainingTensorError, match="regular file"):
            read_tensors(fifo, sha256=digest)


@pytest.mark.parametrize("race_mode", ["replace", "unlink", "hardlink", "touch"])
def test_read_detects_concurrent_file_races(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, race_mode: str
) -> None:
    target = tmp_path / f"target_{race_mode}.safetensors"
    digest = write_tensors(target, _simple_tensors(), metadata={"race": race_mode})
    decoy = tmp_path / f"decoy_{race_mode}.safetensors"
    decoy.write_bytes(target.read_bytes())

    real_read = os.read
    triggered = False

    def racing_read(fd: int, n: int) -> bytes:
        nonlocal triggered
        data = real_read(fd, n)
        if not triggered:
            triggered = True
            if race_mode == "replace":
                os.replace(decoy, target)
            elif race_mode == "unlink":
                target.unlink()
            elif race_mode == "hardlink":
                os.link(target, tmp_path / f"alias_{race_mode}.safetensors")
            elif race_mode == "touch":
                st = target.stat()
                os.utime(target, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000))
        return data

    monkeypatch.setattr(tt.os, "read", racing_read)
    try:
        with pytest.raises(TrainingTensorError, match="changed|removed"):
            read_tensors(target, sha256=digest)
    except PermissionError as exc:
        # Windows can block the racing mutation itself by denying delete/write sharing.
        if os.name != "nt" or not triggered or exc.winerror not in (5, 32):
            raise
        assert hashlib.sha256(target.read_bytes()).hexdigest() == digest
        assert target.stat().st_nlink == 1


def test_malformed_headers_and_framing_rejected_with_matching_sha256(tmp_path: Path) -> None:
    cases: list[tuple[str, bytes, str]] = [
        ("empty_file", b"", "truncated"),
        ("short_4_bytes", b"\x02\x00\x00\x00", "truncated"),
        ("header_len_zero", struct.pack("<Q", 0), "too small"),
        ("header_len_one", struct.pack("<Q", 1) + b"{", "too small"),
        (
            "header_len_exceeds_max",
            struct.pack("<Q", MAX_HEADER_BYTES + 1) + b"{}",
            "exceeds maximum",
        ),
        (
            "header_len_u64_max",
            struct.pack("<Q", 2**64 - 1) + b"{}",
            "exceeds maximum",
        ),
        (
            "header_len_past_eof",
            struct.pack("<Q", 100) + b"{}",
            "exceeds file size",
        ),
        (
            "leading_space",
            _build_raw_safetensors(
                b' {"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}', b"\x01"
            )[0],
            "begin with '{'",
        ),
        (
            "utf8_bom",
            _build_raw_safetensors(
                b'\xef\xbb\xbf{"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}', b"\x01"
            )[0],
            "begin with '{'",
        ),
        (
            "trailing_newline",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}\n', b"\x01"
            )[0],
            "ASCII space padding",
        ),
        (
            "trailing_tab",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}\t', b"\x01"
            )[0],
            "ASCII space padding",
        ),
        (
            "nul_in_header",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}\x00 ', b"\x01"
            )[0],
            "NUL",
        ),
        (
            "trailing_junk",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}junk', b"\x01"
            )[0],
            "ASCII space padding",
        ),
        (
            "invalid_utf8",
            _build_raw_safetensors(
                b'{"\xff":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}', b"\x01"
            )[0],
            "UTF-8",
        ),
        (
            "invalid_json",
            _build_raw_safetensors(b'{"x": [1, 2, }', b"")[0],
            "Malformed safetensors JSON",
        ),
        (
            "deeply_nested_json",
            _build_raw_safetensors(b'{"a":' * 5000 + b"1" + b"}" * 5000, b"")[0],
            "Malformed safetensors JSON|exact keys",
        ),
        (
            "empty_object_zero_tensors",
            _build_raw_safetensors(b"{}", b"")[0],
            "at least one tensor",
        ),
        (
            "metadata_only_zero_tensors",
            _build_raw_safetensors(b'{"__metadata__":{"a":"b"}}', b"")[0],
            "at least one tensor",
        ),
        (
            "duplicate_tensor_key",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]},'
                b'"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "Duplicate JSON key",
        ),
        (
            "duplicate_metadata_key",
            _build_raw_safetensors(
                b'{"__metadata__":{"k":"1","k":"2"},'
                b'"x":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "Duplicate JSON key",
        ),
        (
            "duplicate_entry_field",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","dtype":"U8","shape":[],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "Duplicate JSON key",
        ),
        (
            "json_nan_constant",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[NaN],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "Non-standard JSON constant",
        ),
        (
            "json_float_in_shape",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[1.0],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "floating-point",
        ),
        (
            "json_bool_in_shape",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[true],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "invalid dimension",
        ),
        (
            "json_bool_in_offsets",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[],"data_offsets":[false,true]}}',
                b"\x01",
            )[0],
            "data_offsets",
        ),
        (
            "extra_key_in_entry",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[],"data_offsets":[0,1],"extra":0}}',
                b"\x01",
            )[0],
            "exact keys",
        ),
        (
            "missing_key_in_entry",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[]}}',
                b"\x01",
            )[0],
            "exact keys",
        ),
        (
            "unsupported_dtype_f16",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F16","shape":[1],"data_offsets":[0,2]}}',
                b"\x00\x00",
            )[0],
            "unsupported dtype",
        ),
        (
            "unsupported_dtype_bool",
            _build_raw_safetensors(
                b'{"x":{"dtype":"BOOL","shape":[1],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "unsupported dtype",
        ),
        (
            "zero_dimension",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F32","shape":[2,0],"data_offsets":[0,0]}}',
                b"",
            )[0],
            "invalid dimension",
        ),
        (
            "negative_dimension",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F32","shape":[-1],"data_offsets":[0,4]}}',
                b"\x00\x00\x00\x00",
            )[0],
            "invalid dimension",
        ),
        (
            "too_many_dimensions",
            _build_raw_safetensors(
                json.dumps(
                    {
                        "x": {
                            "dtype": "U8",
                            "shape": [1] * (MAX_TENSOR_DIMS + 1),
                            "data_offsets": [0, 1],
                        }
                    }
                ).encode("utf-8"),
                b"\x01",
            )[0],
            "exceeding maximum",
        ),
        (
            "overflow_dimensions",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F64","shape":[1000000000,1000000000],"data_offsets":[0,8]}}',
                b"\x00" * 8,
            )[0],
            "exceeds limit",
        ),
        (
            "huge_dim_exceeds_dim_max",
            _build_raw_safetensors(
                f'{{"x":{{"dtype":"U8","shape":[{10**40}],"data_offsets":[0,1]}}}}'.encode(),
                b"\x01",
            )[0],
            "invalid dimension",
        ),
        (
            "huge_int_string_digits",
            _build_raw_safetensors(
                b'{"x":{"dtype":"U8","shape":[' + (b"9" * 5000) + b'],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "Malformed safetensors JSON",
        ),
        (
            "offset_length_too_short",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F32","shape":[2],"data_offsets":[0,4]}}',
                b"\x00" * 4,
            )[0],
            "exceeds limit|does not match",
        ),
        (
            "offset_length_too_long",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F32","shape":[1],"data_offsets":[0,8]}}',
                b"\x00" * 8,
            )[0],
            "does not match",
        ),
        (
            "offset_reversed",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F32","shape":[1],"data_offsets":[4,0]}}',
                b"\x00" * 4,
            )[0],
            "out of bounds",
        ),
        (
            "offset_negative_start",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F32","shape":[1],"data_offsets":[-4,0]}}',
                b"\x00" * 4,
            )[0],
            "out of bounds",
        ),
        (
            "leading_hole",
            _build_raw_safetensors(
                b'{"x":{"dtype":"F32","shape":[1],"data_offsets":[4,8]}}',
                b"\x00" * 8,
            )[0],
            "Gap in tensor data_offsets",
        ),
        (
            "interior_hole",
            _build_raw_safetensors(
                b'{"a":{"dtype":"F32","shape":[1],"data_offsets":[0,4]},'
                b'"b":{"dtype":"F32","shape":[1],"data_offsets":[8,12]}}',
                b"\x00" * 12,
            )[0],
            "Gap in tensor data_offsets",
        ),
        (
            "overlapping_offsets",
            _build_raw_safetensors(
                b'{"a":{"dtype":"F32","shape":[2],"data_offsets":[0,8]},'
                b'"b":{"dtype":"F32","shape":[2],"data_offsets":[4,12]}}',
                b"\x00" * 12,
            )[0],
            "overlap",
        ),
        (
            "identical_duplicate_offsets",
            _build_raw_safetensors(
                b'{"a":{"dtype":"F32","shape":[1],"data_offsets":[0,4]},'
                b'"b":{"dtype":"F32","shape":[1],"data_offsets":[0,4]}}',
                b"\x00" * 4,
            )[0],
            "overlap",
        ),
        (
            "trailing_unindexed_bytes",
            _build_raw_safetensors(
                b'{"a":{"dtype":"F32","shape":[1],"data_offsets":[0,4]}}',
                b"\x00" * 5,
            )[0],
            "trailing bytes",
        ),
        (
            "metadata_not_object",
            _build_raw_safetensors(
                b'{"__metadata__":["bad"],"a":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "__metadata__",
        ),
        (
            "metadata_non_string_value",
            _build_raw_safetensors(
                b'{"__metadata__":{"k":1},"a":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "strings",
        ),
        (
            "invalid_tensor_name_traversal",
            _build_raw_safetensors(
                b'{"a/../b":{"dtype":"U8","shape":[],"data_offsets":[0,1]}}',
                b"\x01",
            )[0],
            "Invalid",
        ),
    ]

    for label, blob, pattern in cases:
        path = tmp_path / f"bad_{label}.safetensors"
        digest = _write_raw_blob(path, blob)
        with pytest.raises(TrainingTensorError, match=pattern):
            read_tensors(path, sha256=digest)


@pytest.mark.parametrize(
    ("dtype", "bad_value"),
    [
        (np.float32, float("nan")),
        (np.float32, float("inf")),
        (np.float32, float("-inf")),
        (np.float64, float("nan")),
        (np.float64, float("inf")),
        (np.float64, float("-inf")),
    ],
)
def test_non_finite_floats_rejected_on_write_and_read(
    tmp_path: Path, dtype: type[np.floating[object]], bad_value: float
) -> None:
    out = tmp_path / f"nonfinite_{dtype.__name__}_{bad_value}.safetensors"
    arr = np.array(bad_value, dtype=dtype)
    with pytest.raises(TrainingTensorError, match="non-finite"):
        write_tensors(out, {"scalar": arr}, metadata={})
    assert not out.exists()

    # Validly hashed raw safetensors file containing non-finite float must be rejected on read.
    st_dtype = "F32" if dtype is np.float32 else "F64"
    pack_fmt = "<f" if dtype is np.float32 else "<d"
    payload = struct.pack(pack_fmt, bad_value)
    header = json.dumps(
        {"scalar": {"dtype": st_dtype, "shape": [], "data_offsets": [0, len(payload)]}},
        separators=(",", ":"),
    ).encode("utf-8")
    raw_path = tmp_path / f"raw_nonfinite_{dtype.__name__}_{bad_value}.safetensors"
    digest = _write_raw(raw_path, header, payload)
    with pytest.raises(TrainingTensorError, match="non-finite"):
        read_tensors(raw_path, sha256=digest)


def test_allocation_and_count_bounds(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert DEFAULT_MAX_BYTES == 512 * 1024**2
    assert MAX_HEADER_BYTES == 1 * 1024**2
    assert MAX_TENSOR_COUNT == 4096

    # File larger than max_bytes must fail BEFORE reading any bytes from descriptor.
    out = tmp_path / "bounded.safetensors"
    digest = write_tensors(out, {"w": np.arange(128, dtype=np.float32)}, metadata={})
    file_size = out.stat().st_size

    def fail_if_read(fd: int, n: int) -> bytes:
        raise AssertionError("os.read must not be called when file_size > max_bytes")

    monkeypatch.setattr(tt.os, "read", fail_if_read)
    with pytest.raises(TrainingTensorError, match="exceeds max_bytes"):
        read_tensors(out, sha256=digest, max_bytes=file_size - 1)
    monkeypatch.undo()

    # Exact file_size as max_bytes succeeds.
    loaded, _ = read_tensors(out, sha256=digest, max_bytes=file_size)
    assert loaded["w"].shape == (128,)

    # Invalid max_bytes arguments rejected.
    for bad_limit in (0, -10, True, "1024"):
        with pytest.raises(TrainingTensorError, match="max_bytes"):
            read_tensors(out, sha256=digest, max_bytes=bad_limit)  # type: ignore[arg-type]

    # Tensor count bound on write and read.
    monkeypatch.setattr(tt, "MAX_TENSOR_COUNT", 3)
    four_tensors = {f"t{i}": np.array([i], dtype=np.int32) for i in range(4)}
    with pytest.raises(TrainingTensorError, match="Tensor count"):
        write_tensors(tmp_path / "too_many.safetensors", four_tensors, metadata={})
    assert not (tmp_path / "too_many.safetensors").exists()

    # Build a 4-tensor raw file and confirm read enforces MAX_TENSOR_COUNT too.
    raw_header = json.dumps(
        {
            f"t{i}": {"dtype": "I32", "shape": [1], "data_offsets": [i * 4, (i + 1) * 4]}
            for i in range(4)
        },
        separators=(",", ":"),
    ).encode("utf-8")
    four_path = tmp_path / "four_raw.safetensors"
    four_digest = _write_raw(four_path, raw_header, b"\x00" * 16)
    with pytest.raises(TrainingTensorError, match="Tensor count"):
        read_tensors(four_path, sha256=four_digest)
    monkeypatch.undo()

    # Header size bound on write.
    monkeypatch.setattr(tt, "MAX_HEADER_BYTES", 64)
    with pytest.raises(TrainingTensorError, match="header size"):
        write_tensors(
            tmp_path / "big_header.safetensors",
            {"long_tensor_name_for_header_test": np.array([1.0], dtype=np.float32)},
            metadata={"note": "x" * 64},
        )
    assert not (tmp_path / "big_header.safetensors").exists()
    monkeypatch.undo()

    # Total write size bound on write.
    monkeypatch.setattr(tt, "MAX_WRITE_BYTES", 128)
    with pytest.raises(TrainingTensorError, match="exceeds"):
        write_tensors(
            tmp_path / "too_large.safetensors",
            {"big": np.zeros((64,), dtype=np.float32)},
            metadata={},
        )
    assert not (tmp_path / "too_large.safetensors").exists()


@pytest.mark.parametrize(
    "bad_name",
    [
        "",
        "__metadata__",
        ".",
        "..",
        ".leading",
        "trailing.",
        "/leading",
        "trailing/",
        "a//b",
        "a/../b",
        "a/./b",
        "a..b",
        "a/.hidden",
        "a./b",
        "a\\b",
        "a b",
        "a:b",
        "a\x00b",
        "a\nb",
        "x" * (tt.MAX_TENSOR_NAME_LENGTH + 1),
    ],
)
def test_write_rejects_invalid_tensor_names(tmp_path: Path, bad_name: str) -> None:
    out = tmp_path / "bad_name.safetensors"
    with pytest.raises(TrainingTensorError):
        write_tensors(out, {bad_name: np.array([1], dtype=np.uint8)}, metadata={})
    assert not out.exists()


@pytest.mark.parametrize(
    "bad_value",
    [
        [1.0, 2.0],
        42,
        np.int64(42),
        np.array([True, False], dtype=np.bool_),
        np.array([1.0], dtype=np.float16),
        np.array([1], dtype=np.int8),
        np.array([1], dtype=np.int16),
        np.array([1], dtype=np.uint16),
        np.array([1], dtype=np.uint32),
        np.array([1], dtype=np.uint64),
        np.array([1 + 2j], dtype=np.complex64),
        np.array(["abc"], dtype=object),
        np.array([(1.0,)], dtype=[("x", "f4")]),
        np.ma.masked_array([1.0, 2.0], mask=[False, True], dtype=np.float32),
        np.empty((0,), dtype=np.float32),
        np.empty((2, 0, 3), dtype=np.float32),
        np.ones((1,) * (MAX_TENSOR_DIMS + 1), dtype=np.float32),
    ],
)
def test_write_rejects_unsupported_array_types_dtypes_and_shapes(
    tmp_path: Path, bad_value: object
) -> None:
    out = tmp_path / "bad_val.safetensors"
    with pytest.raises(TrainingTensorError):
        write_tensors(out, {"t": bad_value}, metadata={})  # type: ignore[dict-item]
    assert not out.exists()


def test_write_rejects_invalid_containers_metadata_and_paths(tmp_path: Path) -> None:
    # Empty tensors mapping.
    with pytest.raises(TrainingTensorError, match="at least one tensor"):
        write_tensors(tmp_path / "empty.safetensors", {}, metadata={})

    # Non-mapping tensors / metadata.
    with pytest.raises(TrainingTensorError, match="mapping"):
        write_tensors(tmp_path / "bad.safetensors", [], metadata={})  # type: ignore[arg-type]
    with pytest.raises(TrainingTensorError, match="metadata"):
        write_tensors(tmp_path / "bad.safetensors", _simple_tensors(), metadata=None)  # type: ignore[arg-type]

    # Invalid metadata keys/values (non-str, empty, control char, NUL, lone surrogate, overlong).
    bad_metas: list[object] = [
        {"": "v"},
        {"bad\nkey": "v"},
        {"bad\x00key": "v"},
        {"k": "bad\x00val"},
        {"k": "\ud800"},
        {"k": 123},
        {123: "v"},
        {"k" * (tt.MAX_METADATA_KEY_LENGTH + 1): "v"},
        {"k": "v" * (tt.MAX_METADATA_VALUE_LENGTH + 1)},
        {f"k{i}": "v" for i in range(tt.MAX_METADATA_ENTRIES + 1)},
    ]
    for idx, bad_meta in enumerate(bad_metas):
        out = tmp_path / f"bad_meta_{idx}.safetensors"
        with pytest.raises(TrainingTensorError):
            write_tensors(out, _simple_tensors(), metadata=bad_meta)  # type: ignore[arg-type]
        assert not out.exists()

    # Invalid path arguments.
    for bad_path in (
        str(tmp_path / "str.safetensors"),
        Path(""),
        Path("."),
        Path("/"),
        tmp_path / ".." / "escape.safetensors",
        Path(f"{tmp_path}/nul\x00.safetensors"),
    ):
        with pytest.raises(TrainingTensorError):
            write_tensors(bad_path, _simple_tensors(), metadata={})  # type: ignore[arg-type]

    # Hostile custom Mapping yielding duplicate keys.
    class DuplicateKeyMapping(Mapping[str, np.ndarray]):
        def __getitem__(self, key: str) -> np.ndarray:
            return np.array([1], dtype=np.uint8)

        def __iter__(self) -> Iterator[str]:
            yield "dup"
            yield "dup"

        def __len__(self) -> int:
            return 2

    with pytest.raises(TrainingTensorError, match="Duplicate"):
        write_tensors(tmp_path / "dup.safetensors", DuplicateKeyMapping(), metadata={})


@pytest.mark.skipif(os.name != "nt", reason="Requires native NTFS")
def test_windows_checkpoint_binary_paths_and_failed_flush(tmp_path, monkeypatch):
    from loci_engine.windows_files import check_confidential, open_path

    root = tmp_path / "µ 研究"
    root.mkdir()
    path = root / "checkpoint.safetensors"
    data = np.arange(256, dtype=np.uint8)
    sha = write_tensors(path, {"cpu_rng": data}, metadata={"epoch": "1"})
    assert path.read_bytes().endswith(data.tobytes())
    assert hashlib.sha256(path.read_bytes()).hexdigest() == sha
    with os.fdopen(open_path(path), "rb") as f:
        check_confidential(f.fileno())
    arrays, header = read_tensors(path, sha256=sha)
    np.testing.assert_array_equal(arrays["cpu_rng"], data)
    assert header == {"epoch": "1"}
    for bad in (
        root / "checkpoint.safetensors:stream",
        root / "NUL.bin",
        root / "name.",
        Path("C:relative"),
        Path("//?/" + str(path)),
    ):
        with pytest.raises(TrainingTensorError):
            write_tensors(bad, {"cpu_rng": data}, metadata={})
        with pytest.raises(TrainingTensorError):
            read_tensors(bad, sha256=sha)

    def fail_flush(fd):
        with pytest.raises(OSError):
            root.rename(tmp_path / "moved")
        raise OSError("interrupted flush")

    monkeypatch.setattr(os, "fsync", fail_flush)
    with pytest.raises(OSError, match="interrupted flush"):
        write_tensors(root / "next.safetensors", {"cpu_rng": data}, metadata={})
    assert list(root.iterdir()) == [path]
    assert hashlib.sha256(path.read_bytes()).hexdigest() == sha
