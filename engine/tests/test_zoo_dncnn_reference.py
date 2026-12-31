"""Opt-in numerical and layout tests with the original, locally supplied v0 files."""

import hashlib
import io
import math
import os
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

import numpy as np
import pytest

from loci_engine import zoo_dncnn as dn

ROOT = os.environ.get("LOCI_ZOO_DNCNN_ROOT")
MODEL = dn.MODEL
pytestmark = pytest.mark.skipif(not ROOT, reason="No local tough-lion v0 reference files")


def _read(name, size, sha):
    with (Path(ROOT) / MODEL.artifact_id / name).open("rb") as stream:
        data = stream.read(size + 1)
    assert len(data) == size and hashlib.sha256(data).hexdigest() == sha
    return data


def _tensor(name, sha):
    data = _read(name, 262_272, sha)
    array = np.load(io.BytesIO(data), allow_pickle=False)
    assert array.shape == (1, 1, 256, 256) and array.dtype == np.float32
    assert np.isfinite(array).all()
    return array[0, 0]


def _storage_layout(shape):
    """Expected literal tokens for this finite set of element counts and strides."""

    def integer(n):
        return b"K" + bytes([n]) if n < 256 else b"M" + n.to_bytes(2, "little")

    count = integer(math.prod(shape))
    sizes = b"".join(integer(n) for n in shape)
    strides = b"".join(integer(math.prod(shape[i + 1 :])) for i in range(len(shape)))
    return count + b"tQq", b"K\x00(" + sizes + b"t(" + strides + b"t\x88"


def test_direct_ranges_match_stored_members_and_fixed_geometry():
    data = _read(dn.FILENAME, MODEL.bytes, MODEL.sha256)
    layers = dn._weights(data)
    with ZipFile(io.BytesIO(data)) as archive:
        assert len(archive.namelist()) == len(set(archive.namelist())) == 57
        # The opaque index is never deserialized. Check counts, zero offsets,
        # shapes and contiguous strides by matching literal bytes in sequence.
        index = archive.read("weights/data.pkl")
        assert hashlib.sha256(index).hexdigest() == (
            "c558f03aa320a3657bb6cd9ee474130e854e469eb949670af0ce9c3f059aff0f"
        )
        cursor = 0
        assert len(layers) == 20
        for i, (kernel, bias) in enumerate(layers):
            out_channels, in_channels = (1 if i == 19 else 64), (1 if i == 0 else 64)
            assert kernel.shape == (out_channels, in_channels, 3, 3)
            assert bias.shape == (out_channels,)
            for j, array in enumerate((kernel, bias)):
                member = archive.getinfo(f"weights/data/{2 * i + j}")
                assert member.compress_type == ZIP_STORED
                assert member.file_size == member.compress_size == array.nbytes
                assert array.dtype == np.dtype("<f4") and array.flags.c_contiguous
                assert array.tobytes() == archive.read(member)
                prefix, expected = _storage_layout(array.shape)
                start = index.index(prefix, cursor) + len(prefix) + 1  # one memo ID
                assert index.startswith(expected, start)
                cursor = start + len(expected)


def test_published_prediction_with_model_and_archive_loaders_disabled(monkeypatch):
    import torch

    snapshot = _read(dn.FILENAME, MODEL.bytes, MODEL.sha256)
    image = _tensor("test_input.npy", MODEL.input_sha256)
    target = _tensor("test_output.npy", MODEL.output_sha256)
    assert (image.min(), image.max()) == (0, 1)
    image.flags.writeable = False
    before = image.copy()

    def forbidden(*args, **kwargs):
        pytest.fail("Inference must use fixed numeric ranges only")

    monkeypatch.setattr(torch, "load", forbidden)
    monkeypatch.setattr(torch.jit, "load", forbidden)
    monkeypatch.setattr(ZipFile, "__init__", forbidden)
    estimate = dn.predict(MODEL.profile_id, snapshot, image)
    assert estimate.shape == image.shape and estimate.dtype == np.float32
    assert np.isfinite(estimate).all() and 0 <= estimate.min() < estimate.max() <= 1
    np.testing.assert_allclose(estimate, target, rtol=0, atol=1e-5)
    np.testing.assert_array_equal(image, before, strict=True)
    changed = snapshot[:-1] + bytes([snapshot[-1] ^ 1])
    with pytest.raises(ValueError, match="SHA-256"):
        dn.predict(MODEL.profile_id, changed, image)
