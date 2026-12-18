"""Synthetic checkpoint transactions, including native NTFS sharing and cleanup."""

import hashlib
import os
import subprocess

import numpy as np
import pytest
from test_training_cpsam_data import _build_ckpt

from loci_engine import training_checkpoint as cp
from loci_engine import training_cpsam_data as data

windows = pytest.mark.skipif(os.name != "nt", reason="Requires native Windows NTFS")


@pytest.fixture
def root(tmp_path):
    path = tmp_path.resolve() / "training µ"
    if os.name == "nt":
        from loci_engine.windows_files import managed_directory

        with managed_directory(path, create=True):
            pass
    else:
        path.mkdir()
    return path


def epoch(root, previous=None, check=lambda: None):
    blocks = {key: {"x": np.ones(2, dtype=np.float32)} for key in cp.FAMILIES}
    return cp.commit_epoch(root, {"epoch": 2 if previous else 1}, blocks, previous, check)


def test_lock_exclusion_reentry_and_alias(root):
    with cp.exclusive_run(root):
        with pytest.raises(ValueError, match="already running"), cp.exclusive_run(root):
            pytest.fail("second writer")
        if os.name == "nt":
            with pytest.raises(OSError):
                (root / "training.lock").unlink()
    with cp.exclusive_run(root):
        pass
    os.link(root / "training.lock", root / "alias")
    with pytest.raises(ValueError), cp.exclusive_run(root):
        pytest.fail("accepted hard-linked lock")


def test_selected_recovery_binds_bytes_header_and_arrays(root, monkeypatch):
    state = dict(
        architecture="compact", plan_sha256="a" * 64, runtime_sha256="b" * 64, best_epoch=1
    )
    weights = {k: np.zeros(s, np.float32) for k, s in cp._shapes("compact").items()}
    path = root / "weights.safetensors"
    receipt = cp.selected_weights(root, state, weights)
    blob = path.read_bytes()
    assert receipt == dict(bytes=len(blob), sha256=hashlib.sha256(blob).hexdigest(), epoch=1)
    if os.name == "nt":
        load = cp.load_weights

        def pinned(*args):
            with pytest.raises(OSError):
                path.unlink()
            return load(*args)

        monkeypatch.setattr(cp, "load_weights", pinned)
    assert cp.selected_weights(root, state, weights) == receipt
    with pytest.raises(ValueError, match="differs"):
        cp.selected_weights(root, {**state, "best_epoch": 2}, weights)
    next(iter(weights.values())).fill(1)
    with pytest.raises(ValueError, match="differs"):
        cp.selected_weights(root, state, weights)
    os.link(path, root / "alias")
    with pytest.raises(ValueError):
        cp.selected_weights(root, state, weights)
    assert path.read_bytes() == blob


def test_abort_and_supersede(root):
    previous = epoch(root)
    old = cp._file(root, previous["key"])

    def cancel():
        if len(list(root.glob("checkpoint-*"))) == 2:
            raise InterruptedError

    with pytest.raises(InterruptedError):
        epoch(root, previous, cancel)
    assert list(root.glob("checkpoint-*")) == [old]
    assert cp.load_json(root / "last.json") == previous
    record = epoch(root, previous)
    assert cp.load_json(root / "last.json") == record
    assert not old.exists()


@windows
@pytest.mark.parametrize("abort", [True, False])
@pytest.mark.parametrize("change", ["identical_copy", "overwrite", "alias"])
def test_cleanup_preserves_changed_file(root, monkeypatch, abort, change):
    previous = epoch(root)
    retire = cp._retire_windows
    preserved = []

    def swap(path, identity, sha):
        if change == "identical_copy":
            other = root / "copy"
            other.write_bytes(path.read_bytes())
            os.replace(other, path)
        elif change == "overwrite":
            path.write_bytes(b"x" * path.stat().st_size)
        else:
            os.link(path, root / "alias")
        preserved.append((path, path.read_bytes()))
        retire(path, identity, sha)

    monkeypatch.setattr(cp, "_retire_windows", swap)
    if abort:

        def cancel():
            if len(list(root.glob("checkpoint-*"))) == 2:
                raise InterruptedError

        with pytest.raises(InterruptedError):
            epoch(root, previous, cancel)
        assert cp.load_json(root / "last.json") == previous
    else:
        record = epoch(root, previous)
        assert cp.load_json(root / "last.json") == record
    [(path, blob)] = preserved
    assert path.read_bytes() == blob


@windows
def test_junction_ancestor_rejected(root, monkeypatch):
    _build_ckpt(root / "cpsam", monkeypatch)
    assert data.original(path=root / "cpsam", verify_only=True) == {}
    link = root.parent / "alias"
    subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(link), str(root)], check=True)
    try:
        with pytest.raises((OSError, ValueError)), cp.exclusive_run(link):
            pytest.fail("junction lock")
        with pytest.raises(ValueError):
            data.original(path=link / "cpsam", verify_only=True)
        assert list(root.iterdir()) == [root / "cpsam"]
    finally:
        link.rmdir()
