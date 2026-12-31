"""Opt-in, offline reference and specimen checks for the two exact BioImage.IO v0 files."""

import hashlib
import io
import json
import math
import os
import re
import sys
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pytest
from PIL import Image

from loci_engine import zoo_scsplit as sc
from loci_engine import zoo_scsplit_network as net

REPO = Path(__file__).resolve().parents[2]
ROOT = os.environ.get("LOCI_ZOO_SCSPLIT_ROOT")
pytestmark = pytest.mark.skipif(not ROOT, reason="Set LOCI_ZOO_SCSPLIT_ROOT to the public fixtures")


@pytest.fixture
def qa(monkeypatch):
    monkeypatch.syspath_prepend(str(REPO / "scripts/qa"))
    import zoo_scsplit_verify

    return zoo_scsplit_verify


def _literal(values):
    raw = b"".join(b"K" + bytes([v]) if v < 256 else b"M" + v.to_bytes(2, "little") for v in values)
    return re.escape(b"(" + raw + b"t" if len(values) == 4 else raw + bytes([132 + len(values)]))


@pytest.mark.parametrize("m", sc.MODELS.values(), ids=sc.MODELS)
def test_contiguous_storage_shapes_and_zero_offsets(m, qa):
    from zoo_scsplit_oracle import read_numeric

    folder = Path(ROOT) / m.artifact_id
    data = qa.read(folder / m.filename, m.bytes, m.sha256)
    arrays = read_numeric(m, data)
    assert len(arrays) == 539
    # Check literal sizes and strides in the already pinned, opaque index.
    # Never reconstruct, unpickle or interpret any serialized object.
    with ZipFile(io.BytesIO(data)) as archive:
        assert len(set(archive.namelist())) == len(archive.infolist()) == 544
        index = archive.read(m.filename[:-4] + "/data.pkl")
    memo = rb"(?:q.|r....)"
    for (name, values), (offset, shape) in zip(
        arrays.items(), net._layout(m.start)[3:], strict=True
    ):
        assert values.shape == shape and values.dtype == np.float32
        assert data[offset : offset + values.nbytes] == values.tobytes()
        start = index.index(b"QK\0", index.index(name.encode("ascii"))) + 3
        strides = tuple(math.prod(shape[j + 1 :]) for j in range(len(shape)))
        expected = _literal(shape) + memo + _literal(strides) + memo + rb"\x89"
        assert re.match(expected, index[start : start + 80], re.S), name


@pytest.mark.parametrize("m", sc.MODELS.values(), ids=sc.MODELS)
def test_publisher_raw_native_parity_rng_isolation_cancel_and_identity(m, qa, monkeypatch):
    torch, _ = qa.runtime._import_and_verify_runtime()
    root = Path(ROOT)
    data = qa.read(root / m.artifact_id / m.filename, m.bytes, m.sha256)
    raw, reference, _ = qa.publisher(root, m)
    before = raw.copy()
    rng = torch.random.get_rng_state()

    def forbidden(*args, **kwargs):
        pytest.fail("Unexpected loader in scSplit inference")

    original_init = ZipFile.__init__

    def only_python_metadata(archive, file, *args, **kwargs):
        # The runtime pin check uses importlib.metadata, which probes the
        # interpreter's sys.path (including python312.zip) on each call.
        if not isinstance(file, str) or file not in sys.path:
            pytest.fail("An archive outside the interpreter search path was opened")
        original_init(archive, file, *args, **kwargs)

    monkeypatch.setattr(torch, "load", forbidden)
    monkeypatch.setattr(torch.jit, "load", forbidden)
    monkeypatch.setattr(ZipFile, "__init__", only_python_metadata)
    calls = 0

    def cancel():
        nonlocal calls
        calls += 1
        return calls == 40

    with pytest.raises(InterruptedError):
        sc.predict(m.profile_id, data, raw, cancel_check=cancel)
    assert calls == 40 and not qa.runtime._EXECUTION_LOCK.locked()
    with pytest.raises(ValueError, match="SHA-256"):
        sc.predict(m.profile_id, data[:-1] + bytes([data[-1] ^ 1]), raw)
    raw.flags.writeable = False
    predictions = sc.predict(m.profile_id, data, raw)
    again = sc.predict(m.profile_id, data, raw)
    assert tuple(predictions) == tuple(again) == m.outputs
    for key, expected in zip(m.outputs, reference, strict=True):
        a = predictions[key]
        assert a.dtype == np.float32 and a.shape == m.shape
        assert a.flags.owndata and a.flags.c_contiguous and not a.flags.writeable
        np.testing.assert_array_equal(a, again[key], strict=True)
        np.testing.assert_allclose(a, expected, atol=0.01, rtol=0, equal_nan=False)
        assert np.sqrt(np.mean((a.astype(np.float64) - expected) ** 2)) < 0.001
    np.testing.assert_array_equal(raw, before, strict=True)
    assert torch.equal(rng, torch.random.get_rng_state())


@pytest.mark.parametrize("m", sc.MODELS.values(), ids=sc.MODELS)
def test_optically_mixed_test_crop_paired_references_and_gallery_replay(m, qa):
    from zoo_scsplit_gallery import render

    folder = REPO / "desktop/src/renderer/model-zoo/examples" / m.profile_id
    credit = json.loads((folder / "credit.json").read_text())
    root = Path(ROOT)
    data = qa.source(root, m)
    qa.channel_check(root, m, data)
    triplet = qa.crop(data, credit["sourceIndex"])
    assert credit["inputSha256"] == qa.digest(triplet[2])
    weights = qa.read(root / m.artifact_id / m.filename, m.bytes, m.sha256)
    result = sc.predict(m.profile_id, weights, triplet[2])
    metrics = qa.metrics(triplet, result)
    for i, name in enumerate(m.outputs):
        assert metrics[name]["rOwn"] > metrics[name]["rOther"]
        assert metrics[name]["rOwn"] > metrics[name]["rRawOwn"]
        assert metrics[name]["otherSlope"] > 0.04
        assert credit["referenceSha256"][name] == qa.digest(triplet[i])
        assert credit["scoreSha256"][name] == hashlib.sha256(result[name]).hexdigest()
    for name, view in render(triplet[2], result, credit["screen"]).items():
        with Image.open(folder / name) as image:
            assert image.tobytes() == view.tobytes()


def test_unclipped_negative_estimates_on_real_section(qa):
    model = sc.MODELS["scsplit-htt24"]
    root = Path(ROOT)
    data = qa.source(root, model)
    content = qa.read(root / model.artifact_id / model.filename, model.bytes, model.sha256)
    result = sc.predict(model.profile_id, content, qa.crop(data, 31)[2])
    assert np.count_nonzero(result["sox2"] < 0) > 10_000
