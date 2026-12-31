"""Cell Painting reader contract without external data. See the offline public-field replay."""

import hashlib
import json
import math
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest
from scipy.special import expit

from loci_engine import instanseg_backend as runtime
from loci_engine import zoo_painting as model
from loci_engine import zoo_painting_network as net

CHANNELS = ("DNA", "RNA", "ER", "AGP", "Mito")
DATA = b"placeholder"


def _field(height=192, width=256):
    y, x = np.indices((height, width))
    return np.stack((100 + y, 2 + x, 20 + x * y, 150 + 2 * x + y, 7 + 5 * y + x)).astype("u2")


def _pin(monkeypatch, payload):
    # Test-only numeric payloads. Production always requires the original digest.
    spec = replace(model.MODEL, bytes=len(payload), sha256=hashlib.sha256(payload).hexdigest())
    monkeypatch.setattr(model, "MODEL", spec)
    return bytes(payload)


def test_pinned_profile_and_lazy_reader():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys; from loci_engine import zoo_painting, zoo_painting_network; "
            "assert not {'torch','torchvision','tensorflow','keras','h5py','efficientnet'} "
            "& sys.modules.keys()",
        ],
        check=True,
    )
    m = model.MODEL
    assert m.profile_id == "deepprofiler-cell-painting-v1"
    assert (m.layer, m.feature_count, m.channels) == ("block6a_activation", 672, CHANNELS)
    assert (m.version, m.terms, m.bytes) == ("1.0", "CC-BY-4.0", 19_236_600)
    assert m.filename == "Cell_Painting_CNN_v1.hdf5"
    assert m.url == f"https://zenodo.org/api/records/7114558/files/{m.filename}/content"
    assert m.sha256 == "87b756f579336d606fd3d387b04bd2d422f9d410e5635a5d6b2cda7615833e73"
    with pytest.raises(FrozenInstanceError):
        m.layer = "pool5"


def test_fixed_named_ranges_end_before_block6a_squeeze_and_classifier():
    assert len(net._TENSORS) == 219
    assert hashlib.sha256(repr(net._TENSORS).encode()).hexdigest() == (
        "e8eead7b187697abcaefe2540264cf3c1648eeede1303791c3a8961fe2dfd79e"
    )
    assert net._TENSORS["stem_conv", "kernel"] == (17564504, (3, 3, 5, 32))
    assert net._TENSORS["block6a_dwconv", "depthwise_kernel"] == (6352224, (5, 5, 672, 1))
    assert list(net._TENSORS)[-1] == ("block6a_bn", "moving_variance")
    assert all(name.startswith(("stem_", "block")) for name, _ in net._TENSORS)
    previous = count = 0
    for offset, shape in sorted(net._TENSORS.values()):
        end = offset + math.prod(shape) * 4
        assert offset % 4 == 0 and previous <= offset < end <= model.MODEL.bytes
        previous = end
        count += math.prod(shape)
    assert count == 965_984


def test_reject_unpinned_or_mutable_payloads_before_weight_reads(monkeypatch):
    monkeypatch.setattr(net, "weights", lambda *_: pytest.fail("premature read"))
    data = _pin(monkeypatch, DATA)
    for bad in (None, data[:-1], data + b"!", data[::-1], bytearray(data), memoryview(data)):
        with pytest.raises(ValueError, match="SHA-256"):
            model.predict(bad, None, None, channels=CHANNELS)
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        model.predict(data, None, None, channels=CHANNELS)
    with pytest.raises(InterruptedError):
        model.predict(None, None, None, channels=(), cancel_check=lambda: True)


def test_original_channels_and_bounded_field_only(monkeypatch):
    data = _pin(monkeypatch, DATA)
    monkeypatch.setattr(net, "weights", lambda *_: pytest.fail("premature read"))
    x = _field()
    centers = np.array([[99, 109]])
    for bad in (
        None,
        list(CHANNELS),
        CHANNELS[:-1],
        ("DNA", "ER", "RNA", "AGP", "Mito"),
        ("DNA", "RNA", "ER", "Mito", "AGP"),
        ("DNA", "RNA", "ER", "Mito", "Mito"),
        ("DNA", "RNA", "ER", "AGP", np.str_("Mito")),
    ):
        with pytest.raises(ValueError, match="DNA, RNA"):
            model.predict(data, x, centers, channels=bad)
    constant = x.copy()
    constant[4] = 42
    for bad in (
        None,
        x[0],
        x[:4],
        x[None],
        x[:, :127],
        x[:, :, :127],
        x.transpose(1, 2, 0),
        np.broadcast_to(x[:, :1], (5, 4097, x.shape[2])),
        np.ma.array(x),
        x.astype("i2"),
        x.astype("f4"),
        x.astype(bool),
        constant,
    ):
        with pytest.raises(ValueError, match="channel"):
            model.predict(data, bad, centers, channels=CHANNELS)


def test_original_center_validation_before_conversion(monkeypatch):
    data = _pin(monkeypatch, DATA)
    x = _field()
    for bad in (
        None,
        [[0, 0]],
        np.array([0, 0]),
        np.ones((1, 3)),
        np.empty((0, 2)),
        np.zeros((257, 2)),
        np.zeros((2, 2), dtype=bool),
        np.ones((1, 2), dtype=np.float32),
        np.ma.array([[0, 0]]),
        np.array([[0, -(2**63)]], dtype=np.int64),
        np.array([[2**64 - 1, 0]], dtype=np.uint64),
        np.array([[191.000001, 1]]),
        np.array([[0, 256]]),
        np.array([[-0.1, 56]]),
        np.array([[np.nan, 3]]),
        np.array([[3, np.inf]]),
        np.array([[-np.inf, 55]]),
    ):
        with pytest.raises(ValueError, match="centers"):
            model.predict(data, x, bad, channels=CHANNELS)
    _, centers = model._snapshot(x, np.array([[0, 255], [191, 0]], dtype=np.uint64), CHANNELS)
    np.testing.assert_array_equal(centers, np.array([[0.0, 255.0], [191.0, 0.0]]), strict=True)


@pytest.mark.parametrize("center", [(13.25, 159.5), (100.5, 111.25), (191, 255)])
def test_fractional_non_square_crop_padding_and_per_channel_scaling(center):
    # Bilinear interpolation is exact on these five distinct bilinear surfaces.
    # Compute the ideal continuous values at the TF endpoints, independently in float64.
    field = _field()
    crop, padded = model._crop(field, center)
    y = (center[0] + np.linspace(-64, 64, 128)[:, None]) * 191 / 192
    x = (center[1] + np.linspace(-64, 64, 128)[None, :]) * 255 / 256
    valid = (y >= 0) & (y <= 191) & (x >= 0) & (x <= 255)
    assert padded == np.count_nonzero(~valid)
    assert crop.shape == (5, 128, 128) and crop.dtype == np.float32 and crop.flags.c_contiguous
    assert not crop[:, ~valid].any()
    values = (100 + y, 2 + x, 20 + x * y, 150 + 2 * x + y, 7 + 5 * y + x)
    for actual, surface in zip(crop, values, strict=True):
        pixels = np.where(valid, surface, 0)
        expected = (pixels - pixels.min()) / (np.ptp(pixels) + 1e-7)
        np.testing.assert_allclose(actual, expected, atol=7e-7, rtol=0)


def test_constant_local_plane_and_low_range_epsilon():
    x = _field(128, 128).astype("u1")
    x[1] = 3
    x[2] %= 2
    crop, padded = model._crop(x, (64, 64))
    assert padded == 0 and not crop[1].any()
    expected = x[2].astype(np.float32) / np.float32(1.0000001)
    np.testing.assert_array_equal(crop[2], expected, strict=True)


@pytest.mark.parametrize(
    ("key", "value"),
    [
        (("stem_conv", "kernel"), np.inf),
        (("block3b_dwconv", "depthwise_kernel"), np.nan),
        (("block6a_bn", "moving_variance"), -1),
    ],
)
def test_bad_backbone_values_fail_closed(monkeypatch, key, value):
    raw = bytearray(model.MODEL.bytes)
    offset, _ = net._TENSORS[key]
    np.frombuffer(raw, "<f4", count=1, offset=offset)[0] = value
    with pytest.raises(ValueError, match="weights"):
        model.predict(_pin(monkeypatch, raw), _field(), np.array([[30, 20]]), channels=CHANNELS)
    assert not runtime._EXECUTION_LOCK.locked()


def test_numeric_path_to_exact_activation_with_asymmetric_same_and_residuals(monkeypatch):
    pytest.importorskip("torch")
    payload = bytearray(model.MODEL.bytes)

    def tensor(layer, param):
        offset, shape = net._TENSORS[layer, param]
        return np.frombuffer(payload, "<f4", math.prod(shape), offset).reshape(shape)

    # Route one channel along a scalar path. Select Y even, X odd in the
    # stem and Y odd, X even at every later downsample, including block6a.
    def swish(value):
        return value * expit(value)

    for layer, param in net._TENSORS:
        if param == "gamma":
            tensor(layer, param).fill(1)
            tensor(layer, "moving_variance").fill(0.999)
    field = _field(128, 128)
    tensor("stem_conv", "kernel")[0, 1, 2, 0] = 1.25
    tensor("stem_bn", "beta")[0] = 1
    raw = field[2].astype(np.float64)
    x = swish(1 + 1.25 * (raw[::2, 1::2] - raw.min()) / (np.ptp(raw) + 1e-7))
    for stage, repeats in enumerate(("a", "ab", "ab", "abc", "abc", "a"), start=1):
        for repeat in repeats:
            base = f"block{stage}{repeat}_"
            residual = x
            last = stage == 6
            channel = 671 if last else 0
            if stage != 1:
                tensor(base + "expand_conv", "kernel")[0, 0, 0, channel] = 1
                x = swish(x)
            down = stage in (2, 3, 4, 6) and repeat == "a"
            side = 5 if stage in (3, 5, 6) else 3
            depth = tensor(base + "dwconv", "depthwise_kernel")
            depth[side // 2, side // 2 - int(down), channel, 0] = 1
            if down:
                x = x[1::2, ::2]
            shift = -1.5 if last else 0.5
            tensor(base + "bn", "beta")[channel] = shift
            x = swish(x + shift)
            if last:
                tensor("block6a_bn", "beta")[17] = 3
                break
            tensor(base + "se_reduce", "kernel")[0, 0, 0, 0] = 0.35
            tensor(base + "se_reduce", "bias")[0] = 0.25
            tensor(base + "se_expand", "kernel")[0, 0, 0, 0] = 0.8
            tensor(base + "se_expand", "bias")[0] = -0.5
            tensor(base + "project_conv", "kernel")[0, 0, 0, 0] = 0.75
            x = 0.75 * x * expit(0.8 * swish(0.35 * x.mean() + 0.25) - 0.5)
            if repeat != "a":
                x += residual
    assert x.shape == (4, 4)
    result = model.predict(
        _pin(monkeypatch, payload), field, np.array([[64, 64]]), channels=CHANNELS
    )
    expected = np.zeros((1, 672))
    expected[0, 17] = swish(3)
    expected[0, 671] = x.mean()
    assert expected[0, 17] > 1 and expected[0, 671] < 0
    np.testing.assert_allclose(result.features, expected, atol=5e-7, rtol=0)


def test_single_crop_execution_snapshot_metadata_and_exact_mean_order(monkeypatch):
    torch = pytest.importorskip("torch")
    data = _pin(monkeypatch, DATA)
    field = _field().astype(">u2")[:, ::-1, ::-1]
    centers = np.array([[14.5, 175], [89, 98], [14.5, 175]])[::-1]
    original, locations = field.copy(), centers.copy()
    seen = []
    values = np.random.default_rng(5).normal(size=(4, 4, 672)).astype(np.float32)

    def read(payload, check):
        assert payload is data and runtime._EXECUTION_LOCK.locked()
        field[:] = 0
        centers[:] = 0
        return {}

    def forward(t, state, image, check):
        assert t.is_inference_mode_enabled() and t.are_deterministic_algorithms_enabled()
        assert t.get_num_threads() == 1 and image.device.type == "cpu"
        assert not t.is_autocast_enabled("cpu") and image.dtype == t.float32
        assert image.shape == (1, 5, 128, 128)
        seen.append(image[0].numpy())
        return torch.from_numpy(values.transpose(2, 0, 1).copy())[None]

    monkeypatch.setattr(net, "weights", read)
    monkeypatch.setattr(net, "forward", forward)
    result = model.predict(data, field, centers, channels=CHANNELS)
    meta = json.loads(json.dumps(result.metadata, allow_nan=False))
    assert meta["channels"] == list(CHANNELS) and meta["shape_cyx"] == [5, 192, 256]
    assert meta["runtime"]["device"] == "cpu" and meta["source_dtype"] == ">u2"
    assert meta["model_sha256"] == hashlib.sha256(DATA).hexdigest()
    assert meta["source_sha256"] == hashlib.sha256(original).hexdigest()
    assert meta["centers_yx_float64_sha256"] == hashlib.sha256(locations).hexdigest()
    assert meta["features_sha256"] == hashlib.sha256(result.features).hexdigest()
    assert meta["feature_count"] == 672 and meta["cell_count"] == 3
    for index, (center, observed) in enumerate(zip(locations, seen, strict=True)):
        expected, padded = model._crop(original, center)
        np.testing.assert_array_equal(observed, expected, strict=True)
        assert meta["padded_pixels"][index] == padded
    expected = np.stack([values.mean(axis=0).mean(axis=0)] * 3)
    np.testing.assert_array_equal(result.features, expected, strict=True)
    assert result.features.flags.c_contiguous
    with pytest.raises(ValueError):
        result.features.setflags(write=True)


@pytest.mark.parametrize(
    "failure", ["read", "load", "block", "callback", "late", "shape", "dtype", "nan", "inf", "pool"]
)
def test_cancellation_and_invalid_outputs_release_worker(monkeypatch, failure):
    torch = pytest.importorskip("torch")
    data = _pin(monkeypatch, DATA)
    settings = (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled())
    phase = "start"

    def cancel():
        if phase == "block" and failure == "callback":
            raise TimeoutError("deadline")
        return phase == failure and phase in ("read", "block", "late")

    def read(payload, check):
        nonlocal phase
        phase = "read"
        check()
        return {}

    def forward(t, state, image, check):
        nonlocal phase
        phase = "block"
        check()
        phase = "late"
        output = t.zeros((1, 672, 4, 4))
        if failure == "shape":
            return t.zeros((1, 1280))
        if failure == "dtype":
            return output.double()
        if failure == "pool":
            return output.fill_(t.finfo(t.float32).max)
        return output.fill_(float("inf" if failure == "inf" else "nan"))

    def fail_import():
        raise ValueError("runtime unavailable")

    monkeypatch.setattr(net, "weights", read)
    monkeypatch.setattr(net, "forward", forward)
    if failure == "load":
        monkeypatch.setattr(runtime, "_import_and_verify_runtime", fail_import)
    error = {
        "read": InterruptedError,
        "block": InterruptedError,
        "callback": TimeoutError,
        "late": InterruptedError,
    }.get(failure, ValueError)
    with pytest.raises(error):
        model.predict(data, _field(), np.array([[24, 31]]), channels=CHANNELS, cancel_check=cancel)
    assert not runtime._EXECUTION_LOCK.locked()
    assert (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()) == settings
