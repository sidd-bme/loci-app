"""Independent offline checks against all four BioImage.IO v0 reference pairs."""

import hashlib
import io
import math
import os
import re
import struct
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

import numpy as np
import pytest

from loci_engine import zoo_nafnet as nafnet
from loci_engine import zoo_nafnet_graph as graph

ROOT = os.environ.get("LOCI_ZOO_NAFNET_ROOT")
pytestmark = pytest.mark.skipif(not ROOT, reason="No offline NAFNet-GAN v0 reference set")


def _read(path, size, sha):
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    assert len(data) == size and hashlib.sha256(data).hexdigest() == sha
    return data


def _tensor(path, shape, sha):
    data = _read(path, 128 + 4 * math.prod(shape), sha)
    array = np.load(io.BytesIO(data), allow_pickle=False)
    assert array.shape == (1, 1, *shape) and array.dtype == np.float32
    assert np.isfinite(array).all()
    return array[0, 0]


def _storage_signature(number, shape):
    """Generate expected literal bytes. No instructions from the file are interpreted."""

    def integer(n):
        if n < 256:
            return b"K" + bytes([n])
        if n < 65_536:
            return b"M" + struct.pack("<H", n)
        return b"J" + struct.pack("<i", n)

    # Match only the two observed memo-index widths. All sizes, strides,
    # zero offsets, CPU storage IDs and float counts come from the fixed layout.
    memo = rb"(?:q.|r.{4})"
    digits = str(number).encode("ascii")
    storage = b"X" + struct.pack("<I", len(digits)) + digits
    cpu = b"h\x0c" if number else b"X\x03\0\0\0cpuq\x0c"
    strides = [math.prod(shape[i + 1 :]) for i in range(len(shape))]
    sizes = b"".join(map(integer, shape))
    steps = b"".join(map(integer, strides))
    return (
        re.escape(storage)
        + memo
        + re.escape(cpu + integer(math.prod(shape)) + b"tQ")
        + memo
        + re.escape(b"K\0(" + sizes + b"t(" + steps + b"t\x88")
    )


@pytest.mark.parametrize("key", nafnet.MODELS)
def test_all_direct_byte_ranges_match_the_independent_zip_directory(key):
    model = nafnet.MODELS[key]
    path = Path(ROOT) / model.artifact_id / nafnet.FILENAME
    snapshot = _read(path, model.bytes, model.sha256)
    state = graph.read_state(model, snapshot)
    with ZipFile(io.BytesIO(snapshot)) as archive:
        prefix = "weights-torchscript/"
        infos = archive.infolist()
        assert len(infos) == len(set(archive.namelist())) == 761
        storages = [i for i in infos if i.filename.startswith(prefix + "data/")]
        assert len(storages) == len(state) == 664
        # The opaque index is identical in all four releases. Never deserialize
        # it. Its bytes include a double epsilon for each of 72 LayerNorm2d units.
        index = archive.read(prefix + "data.pkl")
        assert hashlib.sha256(index).hexdigest() == (
            "1da74511c763ccd445d694954e26edc59d73f6d3d2fa71bf681d15ccc17122dc"
        )
        assert index.count(b"G" + struct.pack(">d", 1e-6)) == 72
        cursor = 0
        for i, (member, values) in enumerate(zip(storages, state.values(), strict=True)):
            assert member.filename == f"{prefix}data/{i}" and member.compress_type == ZIP_STORED
            assert member.file_size == member.compress_size == values.nbytes
            assert values.dtype == np.dtype("<f4") and values.flags.c_contiguous
            assert values.tobytes() == archive.read(member)
            match = re.compile(_storage_signature(i, values.shape), re.DOTALL).search(index, cursor)
            assert match is not None, member.filename
            cursor = match.end()


@pytest.mark.parametrize("key", nafnet.MODELS)
def test_native_cpu_matches_published_tensor_without_model_loaders(key, monkeypatch):
    import torch

    model = nafnet.MODELS[key]
    folder = Path(ROOT) / model.artifact_id
    path = folder / nafnet.FILENAME
    snapshot = _read(path, model.bytes, model.sha256)
    x = _tensor(folder / "test_input.npy", model.shape_yx, model.input_sha256)
    y = _tensor(folder / "test_output.npy", model.shape_yx, model.output_sha256)
    x.setflags(write=False)
    original = x.copy()

    def forbidden(*args, **kwargs):
        pytest.fail("The CPU adapter must read fixed numerical ranges only")

    monkeypatch.setattr(torch, "load", forbidden)
    monkeypatch.setattr(torch.jit, "load", forbidden)
    monkeypatch.setattr(ZipFile, "__init__", forbidden)
    actual = nafnet.predict(key, path, x)
    assert actual.dtype == np.float32 and actual.shape == y.shape and np.isfinite(actual).all()
    err = np.abs(actual.astype(float) - y)
    assert np.all(err <= 1e-5 + 1e-5 * np.abs(y.astype(float)))
    assert err.max() <= 1e-6 * np.ptp(x.astype(float))
    np.testing.assert_array_equal(nafnet.predict(key, snapshot, x), actual, strict=True)
    np.testing.assert_array_equal(x, original, strict=True)

    # A second non-square plane exercises actual data dependence and YX orientation.
    flat = np.full((16, 48), -1.5, np.float32)
    np.testing.assert_array_equal(nafnet.predict(key, snapshot, flat), flat, strict=True)
    changed = nafnet.predict(key, snapshot, x[:16, :48][:, ::-1])
    assert changed.shape == (16, 48) and np.ptp(changed) > 0
    assert not np.array_equal(changed, actual[:16, :48])
    other = next(m for m in nafnet.MODELS.values() if m.bytes == model.bytes and m != model)
    with pytest.raises(ValueError, match="SHA-256"):
        nafnet.predict(other.profile_id, snapshot, x)
    with pytest.raises(ValueError, match="SHA-256"):
        nafnet.predict(key, snapshot[:-1] + bytes([snapshot[-1] ^ 1]), x)
