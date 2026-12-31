"""Offline contracts. Real checkpoint and microscopy replay: scripts/qa/verify_trailmap.py."""

import hashlib
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest
from scipy.special import expit

from loci_engine import zoo_trailmap as tm

KEY = "trailmap-axon-210409"


def _image():
    z, y, x = np.ogrid[:72, :72, :72]
    return ((z * 1471 + y * 613 + x * 2113) % 65536).astype(np.uint16)


def test_pinned_cpu_profile_is_immutable_and_lightweight():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_trailmap import MODEL\n"
            "assert not {'torch', 'h5py', 'keras', 'tensorflow'} & sys.modules.keys()",
        ],
        check=True,
    )
    m = tm.MODEL
    assert (m.profile_id, m.filename, m.terms) == (KEY, "AXON_model_210409.hdf5", "MIT")
    assert m.version == "f8c8ed37a3dfb81260a1d026ef0c7bcc5f1e05ff"
    assert m.url == f"https://huggingface.co/dfriedma/trailmap/resolve/{m.version}/{m.filename}"
    assert m.bytes == 229_205_928
    assert m.sha256 == "8d181a8ada8348ce57c9efd5672ee3911da610566b8a200bfcc6cac363a1dc59"
    assert m.shape == (72, 72, 72) and m.dtypes == ("uint16",)
    assert m.outputs == ("axon",) and m.reference_spacing_um == (3.0, 4.0625, 4.0625)
    with pytest.raises(FrozenInstanceError):
        m.sha256 = ""
    for wrong in (None, [], "trailmap", "FOS_model_210815.hdf5", m.filename):
        with pytest.raises(ValueError, match="Unknown"):
            tm.predict(wrong, b"", _image())


def test_reviewed_offsets_are_distinct_and_bounded():
    assert hashlib.sha256(repr((tm._CONV, tm._UP)).encode()).hexdigest() == (
        "4a11f8f46031381a914eb7ca5cad0cf4640e4a14988e919ef550de4b954f9283"
    )
    spans = []
    for inputs, outputs, kernel, *vectors in tm._CONV:
        count = inputs * outputs * (1 if outputs == 1 else 27)
        spans.append((kernel, kernel + count * 4))
        spans.extend((offset, offset + outputs * 4) for offset in vectors)
    for width, kernel, bias in tm._UP:
        spans.extend(((kernel, kernel + width**2 * 32), (bias, bias + width * 4)))
    assert len(spans) == 92
    assert sum(end - start for start, end in spans) == 19_078_337 * 4
    previous = 0
    for start, end in sorted(spans):
        assert previous <= start < end <= tm.MODEL.bytes and start % 4 == 0
        previous = end


@pytest.mark.parametrize(
    "raw",
    [
        None,
        np.zeros((72, 72), np.uint16),
        np.zeros((72, 72, 3), np.uint16),
        np.zeros((1, 72, 72, 72), np.uint16),
        np.zeros((71, 72, 72), np.uint16),
        np.zeros((72, 73, 72), np.uint16),
        np.zeros((72, 72, 71), np.uint16),
        _image().astype(np.float32),
        _image().astype(np.uint8),
        _image().astype(np.int16),
        _image().astype(">u2"),
        np.ma.array(_image(), mask=False),
        np.full((72,) * 3, 4000, np.uint16),
        _image() % 656,
    ],
)
def test_reject_invalid_or_entirely_subthreshold_field_before_weight_access(raw):
    with pytest.raises(ValueError, match="uint16|nonconstant|threshold"):
        tm.predict(KEY, b"", raw)
    assert not tm._LOCK.locked()


def _pin(monkeypatch, data):
    monkeypatch.setattr(
        tm, "MODEL", replace(tm.MODEL, bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
    )


def test_wrong_bytes_fail_before_any_numeric_access(monkeypatch):
    data = b"test identity"
    _pin(monkeypatch, data)
    monkeypatch.setattr(tm, "_weights", lambda *_: pytest.fail("unexpected weight access"))
    for wrong in (data[1:], data + b"x", data[::-1], bytearray(data), memoryview(data), "secret"):
        with pytest.raises(ValueError, match="size and SHA-256") as exc:
            tm.predict(KEY, wrong, _image())
        assert "secret" not in str(exc.value)


def _tiny_checkpoint(monkeypatch, *, skip):
    """Same topology with one channel. Distinguish a skip from the pooled path."""
    data = bytearray()

    def put(value):
        offset = len(data)
        data.extend(np.asarray(value, "<f4").tobytes())
        return offset

    conv = []
    for i in range(14):
        width = 2 if i in (8, 10, 12) else 1
        kernel = np.zeros((3, 3, 3, width, 1))
        kernel[1, 1, 2 if skip and i == 0 else 1, int(skip and i == 12), 0] = 1
        bias = -0.5 if skip and i == 0 else 0
        beta = 0.25 if skip and i == 0 else 0
        # gamma == sqrt(variance + epsilon).
        conv.append((width, 1, put(kernel), put(bias), put(0.25), put(beta), put(0), put(0.0615)))
    conv.append((1, 1, put(-2), put(0.25)))
    up = [(1, put(np.ones((2, 2, 2))), put(0)) for _ in range(3)]
    monkeypatch.setattr(tm, "_CONV", conv)
    monkeypatch.setattr(tm, "_UP", up)
    _pin(monkeypatch, data)
    return bytes(data)


@pytest.mark.parametrize("skip", [False, True])
def test_registered_tiles_relu_before_bn_crop_skip_order_and_single_sigmoid(monkeypatch, skip):
    torch = pytest.importorskip("torch")
    checkpoint = _tiny_checkpoint(monkeypatch, skip=skip)
    raw = _image()[::-1, :, ::-1]
    original = raw.copy()
    raw.setflags(write=False)
    before = torch.get_num_threads()
    with torch.autocast("cpu", enabled=True):
        outputs = tm.predict(KEY, checkpoint, raw)
    assert torch.get_num_threads() == before and not tm._LOCK.locked()
    assert outputs.keys() == {"axon"}
    actual = outputs["axon"]
    assert actual.shape == raw.shape and actual.dtype == np.float32
    assert actual.flags.owndata and actual.flags.c_contiguous
    np.testing.assert_array_equal(raw, original)
    x = original.astype(np.float32) / 65535
    if skip:
        values = np.maximum(x[:, :, np.minimum(np.arange(72) + 1, 71)] - 0.5, 0) + 0.25
    else:
        values = np.full_like(x, np.nan)
        for index in np.ndindex(2, 2, 2):
            starts = np.multiply(index, 36)
            axes = [np.clip(np.arange(a - 14, a + 50), 0, 71) for a in starts]
            field = x[np.ix_(*axes)]
            pooled = field.reshape(8, 8, 8, 8, 8, 8).max(axis=(1, 3, 5))
            centers = np.arange(14, 50) // 8
            region = tuple(slice(i, i + 36) for i in starts)
            values[region] = pooled[np.ix_(centers, centers, centers)]
    np.testing.assert_allclose(actual, expit(0.25 - 2 * values), rtol=0, atol=3e-7)


@pytest.mark.parametrize("same", [False, True])
def test_slab_context_matches_unsplit_3d_convolution(monkeypatch, same):
    torch = pytest.importorskip("torch")
    f = torch.nn.functional
    x = torch.arange(2 * 11 * 7 * 9, dtype=torch.float32).reshape(1, 2, 11, 7, 9) % 31
    w = torch.arange(2 * 3 * 27, dtype=torch.float32).reshape(3, 2, 3, 3, 3) % 13
    bias = torch.tensor([1.0, 2.0, 3.0])
    d, h, width = (11, 7, 9) if same else (9, 5, 7)
    monkeypatch.setattr(tm, "_SCRATCH_BYTES", 2 * 27 * h * width * 4 * 2)
    calls = []
    actual = tm._convolve(f, x, w, bias, same, lambda: calls.append(1))
    assert len(calls) == (d + 1) // 2
    torch.testing.assert_close(actual, f.conv3d(x, w, bias, padding=int(same)), rtol=0, atol=0)


def test_exact_background_gate_and_snapshot(monkeypatch):
    torch = pytest.importorskip("torch")
    raw = np.full((72,) * 3, 655, dtype=np.uint16)
    raw[-1, 0, -1] = 656
    data = b"snapshot"
    _pin(monkeypatch, data)
    calls = []

    def load(*_):
        raw.fill(65535)

    def run(runtime, layers, tile, check):
        assert torch.is_inference_mode_enabled() and not torch.is_autocast_enabled("cpu")
        assert torch.get_num_threads() == 1
        assert tile.shape == (1, 1, 64, 64, 64) and tile.dtype == torch.float32
        assert tile[0, 0, 63, 0, 63] == np.float32(656 / 65535)
        calls.append(1)
        return torch.zeros((1, 1, 36, 36, 36))

    monkeypatch.setattr(tm, "_weights", load)
    monkeypatch.setattr(tm, "_forward", run)
    scores = tm.predict(KEY, data, raw)["axon"]
    assert calls == [1]
    expected = np.zeros((72,) * 3, np.float32)
    expected[36:, :36, 36:] = 0.5
    np.testing.assert_array_equal(scores, expected)


@pytest.mark.parametrize("slot,bad", [(2, np.nan), (3, np.inf), (7, -1)])
def test_invalid_weight_or_variance_fails_closed(monkeypatch, slot, bad):
    pytest.importorskip("torch")
    data = bytearray(_tiny_checkpoint(monkeypatch, skip=False))
    offset = tm._CONV[7][slot]
    data[offset : offset + 4] = np.asarray(bad, dtype="<f4").tobytes()
    _pin(monkeypatch, data)
    with pytest.raises(ValueError, match="numerical weights"):
        tm.predict(KEY, bytes(data), _image())
    assert not tm._LOCK.locked()


@pytest.mark.parametrize("issue", ["shape", "channels", "dtype", "nan", "infinity"])
def test_invalid_logits_cannot_be_broadcast_or_hidden_by_sigmoid(monkeypatch, issue):
    torch = pytest.importorskip("torch")
    data = b"logits"
    _pin(monkeypatch, data)
    logits = torch.zeros((1, 1, 36, 36, 36))
    if issue == "shape":
        logits = logits[..., 0]
    elif issue == "channels":
        logits = logits.expand(1, 2, 36, 36, 36)
    elif issue == "dtype":
        logits = logits.double()
    else:
        logits[0, 0, -1, -1, -1] = np.nan if issue == "nan" else np.inf
    monkeypatch.setattr(tm, "_weights", lambda *_: None)
    monkeypatch.setattr(tm, "_forward", lambda *_: logits)
    with pytest.raises(ValueError, match="tile logits"):
        tm.predict(KEY, data, _image())
    assert not tm._LOCK.locked()


def test_runtime_drift_never_reaches_tensor_reader(monkeypatch):
    torch = pytest.importorskip("torch")
    data = b"runtime"
    _pin(monkeypatch, data)
    monkeypatch.setattr(tm, "_weights", lambda *_: pytest.fail("unexpected weight access"))
    for obj, attr, value in (
        (torch.version, "git_version", "other"),
        (torch.version, "cuda", "other"),
        (torch, "__version__", "other"),
        (np, "__version__", "other"),
    ):
        with monkeypatch.context() as patch, pytest.raises(ValueError, match="pinned CPU"):
            patch.setattr(obj, attr, value)
            tm.predict(KEY, data, _image())


def test_cancel_before_access_mid_field_and_after_last_tile(monkeypatch):
    torch = pytest.importorskip("torch")
    with pytest.raises(InterruptedError):
        tm.predict(KEY, b"", None, cancel_check=lambda: True)
    data = b"abort"
    _pin(monkeypatch, data)
    raw = _image()
    count = 0
    previous = torch.get_num_threads()

    def run(*_):
        nonlocal count
        with pytest.raises(ValueError, match="already running"):
            tm.predict(KEY, data, raw)
        count += 1
        return torch.zeros((1, 1, 36, 36, 36))

    def stop():
        if count == 2:
            raise PermissionError("revoked")

    monkeypatch.setattr(tm, "_weights", lambda *_: None)
    monkeypatch.setattr(tm, "_forward", run)
    with pytest.raises(PermissionError, match="revoked"):
        tm.predict(KEY, data, raw, cancel_check=stop)
    assert count == 2 and not tm._LOCK.locked()
    count = 0
    with pytest.raises(InterruptedError):
        tm.predict(KEY, data, raw, cancel_check=lambda: count == 8)
    assert count == 8 and not tm._LOCK.locked()
    assert torch.get_num_threads() == previous
