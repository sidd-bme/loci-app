"""Opt in with LOCI_ZOO_RESTORE_ROOT pointing at the offline public reference set."""

import hashlib
import io
import math
import os
import pickletools
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pytest

from loci_engine import zoo_restore_graph as graph
from loci_engine.zoo_restore import RESTORERS, predict, predict_field

ROOT = os.environ.get("LOCI_ZOO_RESTORE_ROOT")
pytestmark = pytest.mark.skipif(not ROOT, reason="No offline CAREamics public reference set")


def _tensor(path, model, sha):
    with path.open("rb") as stream:
        data = stream.read(model.test_bytes + 1)
    assert len(data) == model.test_bytes and hashlib.sha256(data).hexdigest() == sha
    x = np.load(io.BytesIO(data), allow_pickle=False)
    assert x.dtype == np.float32 and x.shape == (1, 1, *model.shape_yx) and np.isfinite(x).all()
    return x[0, 0]


@pytest.mark.parametrize("key", RESTORERS)
def test_state_index_matches_reviewed_layout_without_deserialization(key):
    model = RESTORERS[key]
    with (Path(ROOT) / "inputs" / model.artifact_id / "weights.pth").open("rb") as stream:
        data = stream.read(model.bytes + 1)
    assert len(data) == model.bytes and hashlib.sha256(data).hexdigest() == model.sha256
    with ZipFile(io.BytesIO(data)) as archive:
        # Disassemble the two pinned protocol-2 indexes as inert tokens. The
        # names, storage order, dtypes and stride assumptions are testable.
        tokens = [
            (op.name, value)
            for op, value, _ in pickletools.genops(archive.read("weights/data.pkl"))
        ]
    layout = tuple(graph._layout(model.n2v2))
    offsets = [i for i, (name, _) in enumerate(tokens) if name == "BINPERSID"]
    assert len(offsets) == len(layout)
    start = 0
    for number, (offset, (name, shape)) in enumerate(zip(offsets, layout, strict=True)):
        record = tokens[start:offset]
        start = offset + 1
        assert ("BINUNICODE", name) in record and ("BINUNICODE", str(number)) in record
        # FloatStorage and LongStorage use memo entries 5 and 71 respectively.
        kind = "torch FloatStorage" if shape else "torch LongStorage"
        memo = 5 if shape else 71
        if ("GLOBAL", kind) in record:
            assert record[record.index(("GLOBAL", kind)) + 1] == ("BINPUT", memo)
        else:
            assert ("BINGET", memo) in record
        assert [n for op, n in record if op.startswith("BININT")][-1] == math.prod(shape)
        end = tokens.index(("NEWFALSE", None), start)
        sizes = [n for op, n in tokens[start:end] if op.startswith("BININT")]
        strides = [math.prod(shape[axis + 1 :]) for axis in range(len(shape))]
        assert sizes == [0, *shape, *strides]


@pytest.mark.parametrize("key", RESTORERS)
def test_published_tensors_from_path_and_managed_bytes(key, monkeypatch):
    import torch

    def forbidden(*args, **kwargs):
        pytest.fail("Numerical restoration does not use a model loader")

    monkeypatch.setattr(torch, "load", forbidden)
    monkeypatch.setattr(torch.jit, "load", forbidden)
    m = RESTORERS[key]
    folder = Path(ROOT) / "inputs" / m.artifact_id
    source = _tensor(folder / "inputs.npy", m, m.input_sha256)
    target = _tensor(folder / "outputs.npy", m, m.output_sha256)
    checkpoint = folder / "weights.pth"
    source.setflags(write=False)
    actual = predict(key, checkpoint, source)
    assert actual.dtype == np.float32 and np.isfinite(actual).all()
    # The tolerance is declared in each published v1 RDF and checked by the QA script.
    np.testing.assert_allclose(actual.astype(float), target.astype(float), atol=0.01, rtol=0.01)
    with checkpoint.open("rb") as stream:
        frozen = stream.read(m.bytes + 1)
    np.testing.assert_array_equal(predict(key, frozen, source), actual, strict=True)
    with pytest.raises(ValueError, match="SHA-256"):
        predict(key, frozen[:-1] + bytes([frozen[-1] ^ 1]), source)

    # A non-reference field must use its pixels. Restrict the second pass to one small crop.
    mirrored = source[:, ::-1]
    crop = predict_field(key, frozen, mirrored, crop_yx=(0, 0, 64, 64))
    assert not np.array_equal(crop, actual[:64, :64])
