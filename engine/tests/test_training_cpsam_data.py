"""Regression tests for loci_engine.training_cpsam_data."""

from __future__ import annotations

import ast
import hashlib
import math
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from loci_engine import cellpose_backend as cb
from loci_engine import training_cpsam_data as cpsam

# 11 entries so lexical order ["0","1","10","2",...] diverges from numeric order.
_STORAGE: tuple[tuple[str, tuple[int, ...]], ...] = (
    ("W2", (2, 1, 2, 2)),
    ("encoder.pos_embed", (1, 4, 4, 2)),
    ("encoder.patch_embed.proj.weight", (2, 3, 4, 4)),
    *((f"encoder.blocks.{i}.norm1.weight", (2,)) for i in range(6)),
    ("out.weight", (3, 2, 1, 1)),
    ("out.bias", (3,)),
)
_HDR, _GAP, _TRL = 40, 12, 24


def _build_ckpt(path: Path, mp: pytest.MonkeyPatch | None = None, *, trailer: int = _TRL):
    raw = {
        n: ((np.arange(math.prod(s), dtype=np.float32) - 1.5) * 0.25 + (i + 1) * 10.0)
        .reshape(s)
        .astype("<f4")
        for i, (n, s) in enumerate(_STORAGE)
    }
    order = sorted(range(len(_STORAGE)), key=str)
    gaps = [bytes([(0xA0 + p) & 0xFF]) * _GAP if p else b"" for p in range(len(order))]
    body = b"".join(g + raw[_STORAGE[idx][0]].tobytes() for g, idx in zip(gaps, order, strict=True))
    blob = bytes([0x5A]) * _HDR + body + bytes([0x3C]) * trailer
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(blob)
    sha = hashlib.sha256(blob).hexdigest()
    spec = cb.CellposeModelSpec(cb.CELLPOSE_SAM_WEBSITE_SPEC.profile_id, "cpsam", sha, len(blob))
    if mp is not None:
        mp.setattr(cpsam, "ORIGINAL", spec)
        mp.setattr(cpsam, "_storage", lambda: iter(_STORAGE))
        mp.setattr(cpsam, "FIRST_TENSOR", _HDR)
        mp.setattr(cpsam, "TENSOR_GAP", _GAP)
        mp.setattr(cpsam, "TENSOR_COUNT", len(_STORAGE))
    return spec, raw, blob


def test_no_torch_or_archive_loader_imported(tmp_path: Path) -> None:
    tree = ast.parse(Path(cpsam.__file__).read_text(encoding="utf-8"))
    mods = {
        (a.name if isinstance(n, ast.Import) else n.module or "").split(".", 1)[0]
        for n in ast.walk(tree)
        if isinstance(n, (ast.Import, ast.ImportFrom))
        for a in (n.names if isinstance(n, ast.Import) else [None])
    }
    assert not (mods & {"torch", "cellpose", "pickle", "_pickle", "zipfile", "tarfile"})
    home = tmp_path / "home"
    spec, _, _ = _build_ckpt(home / ".cellpose" / "models" / "cpsam")
    script = (
        "import os, sys\n"
        "class _B:\n"
        "    def find_spec(self, n, p=None, t=None):\n"
        "        if n.split('.', 1)[0] in {'torch', 'cellpose'}: raise AssertionError(n)\n"
        "sys.meta_path.insert(0, _B())\n"
        "os.environ['HOME'] = os.environ['USERPROFILE'] = sys.argv[1]\n"
        "from loci_engine import cellpose_backend as cb, training_cpsam_data as d\n"
        "p, S = d.remote_checkpoint(), cb.CellposeModelSpec\n"
        "d.ORIGINAL = S('cellpose-sam-website', 'cpsam', sys.argv[2], int(sys.argv[3]))\n"
        "assert d.original(path=p, verify_only=True) == {}\n"
        "assert not (set(sys.modules) & {'torch', 'cellpose'})\n"
    )
    cmd = [sys.executable, "-B", "-c", script, str(home), spec.sha256, str(spec.size_bytes)]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)
    assert proc.returncode == 0, proc.stderr


def test_pinned_layout_schema_shapes_order_and_trailer_math() -> None:
    orig = cpsam.ORIGINAL
    assert orig is cb.CELLPOSE_SAM_WEBSITE_SPEC and orig is not cb.CELLPOSE_SAM_V2_SPEC
    assert (orig.artifact_id, orig.size_bytes) == ("cpsam", 1_233_587_898)
    assert orig.sha256 == "e1440429eb384f95afe32bcba6510f90d518eaedc917ede549bed6804004abe2"
    assert (cpsam.ARCHITECTURE, cpsam.ADAPTER) == ("cpsam_neck", "loci.cells-cpsam-neck/v1")
    assert (cpsam.FIRST_TENSOR, cpsam.TENSOR_GAP, cpsam.TENSOR_COUNT) == (57088, 128, 348)
    assert (cpsam.TILE, cpsam.LAYER_COUNT) == (256, 24)
    assert cpsam.TRAINABLE == {**cpsam.NECK, "out.weight": (256, 256, 1, 1), "out.bias": (256,)}
    storage = list(cpsam._storage())
    assert len(storage) == len({n for n, _ in storage}) == 348
    assert storage[:4] == [
        ("W2", (192, 3, 8, 8)),
        ("encoder.pos_embed", (1, 64, 64, 1024)),
        ("encoder.patch_embed.proj.weight", (1024, 3, 16, 16)),
        ("encoder.patch_embed.proj.bias", (1024,)),
    ]
    assert storage[-8:] == [
        *cpsam.NECK.items(),
        ("out.weight", (192, 256, 1, 1)),
        ("out.bias", (192,)),
    ]
    by_name = dict(storage)
    assert all(
        by_name[f"encoder.blocks.{i}.attn.rel_pos_{ax}"] == ((127, 64) if i % 6 == 5 else (27, 64))
        for i in range(cpsam.LAYER_COUNT)
        for ax in ("h", "w")
    )
    payload = sum(math.prod(shape) * 4 for _, shape in storage)
    assert orig.size_bytes - (cpsam.FIRST_TENSOR + 347 * cpsam.TENSOR_GAP + payload) == 28474
    order = sorted(range(cpsam.TENSOR_COUNT), key=str)
    assert order[:5] == [0, 1, 10, 100, 101] and order.index(10) < order.index(2)


@pytest.mark.skipif(os.name == "nt", reason="POSIX remote worker home and UID")
def test_remote_checkpoint_home_symlink_sublinks_and_posix_uid(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_home, home_link = tmp_path / "gpfs_home", tmp_path / "home_mount"
    real_home.mkdir()
    home_link.symlink_to(real_home)
    monkeypatch.setenv("HOME", str(home_link))
    monkeypatch.setenv(cb.MODEL_HOME_ENV, str(tmp_path / "ignored_zoo"))
    resolved = cpsam.remote_checkpoint()
    assert resolved == real_home.resolve() / ".cellpose" / "models" / "cpsam"
    _build_ckpt(resolved, monkeypatch)
    assert cpsam.original(path=resolved, verify_only=True) == {}
    with pytest.raises(ValueError):
        cpsam.original(path=home_link / ".cellpose" / "models" / "cpsam", verify_only=True)
    if hasattr(os, "geteuid"):
        with monkeypatch.context() as mp:
            mp.setattr(os, "geteuid", lambda: real_home.stat().st_uid + 1)
            with pytest.raises(ValueError, match="private home"):
                cpsam.remote_checkpoint()
    bad_file = tmp_path / "not_a_dir"
    bad_file.write_bytes(b"x")
    for bad_home, exc in ((bad_file, ValueError), (tmp_path / "missing", FileNotFoundError)):
        monkeypatch.setenv("HOME", str(bad_home))
        with pytest.raises(exc):
            cpsam.remote_checkpoint()
    decoy = tmp_path / "decoy"
    _build_ckpt(decoy / "models" / "cpsam")
    for rel, dst in (
        (".cellpose", decoy),
        (".cellpose/models", decoy / "models"),
        (".cellpose/models/cpsam", decoy / "models" / "cpsam"),
    ):
        sub = tmp_path / f"sub_{rel.replace('/', '_')}"
        (sub / rel).parent.mkdir(parents=True, exist_ok=True)
        (sub / rel).symlink_to(dst)
        monkeypatch.setenv("HOME", str(sub))
        with pytest.raises(ValueError):
            cpsam.original(path=cpsam.remote_checkpoint(), verify_only=True)


def test_original_verify_only_default_path_and_bounded_guards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(cb.MODEL_HOME_ENV, str(tmp_path / "zoo"))
    managed = cb.managed_model_path(cb.CELLPOSE_SAM_WEBSITE_SPEC.profile_id)
    spec, _, blob = _build_ckpt(managed)
    monkeypatch.setattr(cpsam, "ORIGINAL", spec)
    monkeypatch.setattr(cpsam, "_storage", lambda: pytest.fail("parsed in verify_only"))
    checks: list[int] = []
    assert cpsam.original(check=lambda: checks.append(1), verify_only=True) == {} and checks
    fifo, leaf = tmp_path / "pipe", tmp_path / "leaf_link"
    invalid = [tmp_path / "missing", tmp_path]
    if os.name != "nt":
        os.mkfifo(fifo)
        leaf.symlink_to(managed)
        invalid.extend([fifo, leaf])
    for bad_path in invalid:
        with pytest.raises(ValueError):
            cpsam.original(path=bad_path, verify_only=True)
    for variant in (blob[:-1], blob + b"\x00"):
        bad = tmp_path / f"size_{len(variant)}"
        bad.write_bytes(variant)
        with pytest.raises(ValueError):
            cpsam.original(path=bad, check=lambda: pytest.fail("read past size"), verify_only=True)
    for off in (0, len(blob) // 2, len(blob) - 1):
        corrupted = bytearray(blob)
        corrupted[off] ^= 0x01
        managed.write_bytes(corrupted)
        with pytest.raises(ValueError, match="SHA-256"):
            cpsam.original(verify_only=True)
    managed.write_bytes(blob)
    os.link(managed, tmp_path / "hardlink_alias")
    with pytest.raises(ValueError):
        cpsam.original(verify_only=True)


def test_original_reader_lexical_order_stride_logical_views_and_trailer_bounds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ckpt = tmp_path / "cpsam"
    _, raw, _ = _build_ckpt(ckpt, monkeypatch)
    tensors = cpsam.original(path=ckpt)
    assert list(tensors) == [_STORAGE[i][0] for i in sorted(range(len(_STORAGE)), key=str)]
    pos, proj = tensors["encoder.pos_embed"], tensors["encoder.patch_embed.proj.weight"]
    assert pos.shape == (1, 2, 2, 2) and np.array_equal(
        pos, raw["encoder.pos_embed"][:, ::2, ::2, :]
    )
    assert proj.shape == (2, 3, 2, 2)
    assert np.array_equal(proj, raw["encoder.patch_embed.proj.weight"][:, :, ::2, ::2])
    vals = list(tensors.values())
    for name, arr in tensors.items():
        assert arr.dtype == np.float32 and arr.flags.c_contiguous and arr.flags.owndata
        assert arr.base is None
        if name not in {"encoder.pos_embed", "encoder.patch_embed.proj.weight"}:
            assert np.array_equal(arr, raw[name].astype(np.float32))
    assert all(not np.shares_memory(a, b) for i, a in enumerate(vals) for b in vals[i + 1 :])
    for name in ("encoder.pos_embed", "encoder.patch_embed.proj.weight"):
        src = raw[name].copy()
        view = cpsam._logical(name, src)
        assert view.base is None and not np.shares_memory(view, src)
        snap = view.copy()
        src.fill(-999.0)
        assert np.array_equal(view, snap)
    for bad_trailer in (0, 64 * 1024):
        bad = tmp_path / f"trailer_{bad_trailer}"
        _build_ckpt(bad, monkeypatch, trailer=bad_trailer)
        with pytest.raises(ValueError, match="layout"):
            cpsam.original(path=bad)


@pytest.mark.parametrize(
    ("mode", "verify_only", "pattern"),
    [
        ("replace_inode", False, "changed during verification"),
        ("touch_mtime", False, "changed during verification"),
        ("add_hardlink", True, "changed during verification"),
        ("swap_parent", False, "Parent directory changed"),
        ("truncate", False, "Incomplete"),
        ("append_byte", True, "SHA-256"),
    ],
)
def test_original_detects_mid_read_mutations(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, verify_only: bool, pattern: str
) -> None:
    parent = tmp_path / f"dir_{mode}"
    ckpt, decoy = parent / "cpsam", tmp_path / f"decoy_{mode}"
    _, _, blob = _build_ckpt(ckpt, monkeypatch)
    decoy.write_bytes(blob)
    done = False

    def mutate() -> None:
        nonlocal done
        if done:
            return
        done = True
        if mode == "replace_inode":
            os.replace(decoy, ckpt)
        elif mode == "touch_mtime":
            os.utime(ckpt, ns=(ckpt.stat().st_atime_ns, ckpt.stat().st_mtime_ns + 2_000_000))
        elif mode == "add_hardlink":
            os.link(ckpt, tmp_path / f"hl_{mode}")
        elif mode == "swap_parent":
            parent.rename(tmp_path / f"moved_{mode}")
            parent.mkdir()
            (parent / "cpsam").write_bytes(blob)
        elif mode == "truncate":
            os.truncate(ckpt, len(blob) - 1)
        else:
            ckpt.write_bytes(blob + b"X")

    if os.name == "nt":
        # NTFS either blocks the mutation or the pinned reader rejects the change.
        with pytest.raises(ValueError) as failure:
            cpsam.original(path=ckpt, check=mutate, verify_only=verify_only)
        assert done
        if isinstance(failure.value.__cause__, PermissionError):
            assert ckpt.read_bytes() == blob
        else:
            assert "changed" in str(failure.value) or pattern in str(failure.value)
        return

    with pytest.raises(ValueError, match=pattern):
        cpsam.original(path=ckpt, check=mutate, verify_only=verify_only)


def test_original_pre_open_swap_and_cancellation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ckpt, decoy = tmp_path / "cpsam", tmp_path / "decoy"
    _, _, blob = _build_ckpt(ckpt, monkeypatch)
    decoy.write_bytes(blob)
    real_open = os.open

    def swap_open(path_arg, flags, *args, **kwargs):
        if path_arg == "cpsam":
            os.replace(decoy, ckpt)
        return real_open(path_arg, flags, *args, **kwargs)

    if os.name == "nt":

        def assert_pinned():
            with pytest.raises(PermissionError):
                os.replace(decoy, ckpt)

        assert cpsam.original(path=ckpt, check=assert_pinned, verify_only=True) == {}
    else:
        with monkeypatch.context() as mp:
            mp.setattr(cpsam.os, "open", swap_open)
            with pytest.raises(ValueError, match="replaced"):
                cpsam.original(path=ckpt, verify_only=True)
    for verify_only in (True, False):
        calls, limit = 0, (1 if verify_only else 2)

        def cancel(stop=limit) -> None:
            nonlocal calls
            calls += 1
            if calls == stop:
                raise InterruptedError("cancelled")

        with pytest.raises(InterruptedError, match="cancelled"):
            cpsam.original(path=ckpt, check=cancel, verify_only=verify_only)
        assert calls == limit
