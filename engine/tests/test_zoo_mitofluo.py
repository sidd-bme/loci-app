"""Offline contracts. The public checkpoint replay lives in scripts/qa/verify_mitofluo.py."""

import hashlib
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest
from scipy.special import expit

from loci_engine import zoo_mitofluo as mito
from loci_engine import zoo_mitofluo_network as graph

ID = "mitosegnet"
DATA = b"small byte-contract fixture"


def _plane(h=256, w=255):
    y, x = np.ogrid[:h, :w]
    return ((7 * y + x**2) % 256).astype(np.uint8)


@pytest.fixture
def pinned(monkeypatch):
    model = replace(mito.MODELS[ID], bytes=len(DATA), sha256=hashlib.sha256(DATA).hexdigest())
    monkeypatch.setattr(mito, "MODELS", {ID: model})
    return model


def test_closed_registry_and_native_limits():
    assert set(mito.MODELS) == {ID}
    p = mito.MODELS[ID]
    assert (p.profile_id, p.version, p.terms) == (ID, "v1", "CC-BY-4.0")
    assert p.url == "https://zenodo.org/api/records/3539340/files/MitoSegNet_model.hdf5/content"
    assert p.rdf_url == "https://zenodo.org/records/3539340"
    assert p.bytes == 372_759_392
    assert p.sha256 == "6269a1cbfc95d550e416c1ab33fb9ebc3e2b725525dea5610d144bc7a84855fa"
    assert p.spacing_um is None
    assert (p.min_side, p.max_side, p.max_pixels) == (128, 1024, 1_048_576)
    with pytest.raises(FrozenInstanceError):
        p.name = "new"
    with pytest.raises(TypeError):
        mito.MODELS[ID] = p
    for wrong in ("zenodo-3539340", "biapy-resunetpp-mitochondria", None, []):
        with pytest.raises(ValueError, match="Unknown"):
            mito.predict(wrong, DATA, _plane())


@pytest.mark.parametrize(
    "image",
    [
        [[1, 2]],
        _plane(127, 256),
        _plane(256, 1025),
        np.zeros((256, 256), np.uint8),
        _plane()[None],
        np.stack([_plane()] * 3, axis=-1),
        np.ma.array(_plane(), mask=False),
        _plane().astype(np.uint16),
        _plane().astype(bool),
        _plane().astype(np.float32) / 255,
        np.full((256, 256), np.inf, np.float32),
    ],
)
def test_refuse_input_before_checkpoint_access(image):
    with pytest.raises(ValueError, match="uint8|nonconstant"):
        mito.predict(ID, b"", image)


def test_only_pinned_immutable_bytes_enter_runtime(pinned, tmp_path, monkeypatch):
    monkeypatch.setattr(graph, "network", lambda *_: pytest.fail("unexpected weight access"))
    for invalid in (
        DATA[1:],
        DATA + b"x",
        DATA[::-1],
        bytearray(DATA),
        memoryview(DATA),
        tmp_path / "private-file",
    ):
        with pytest.raises(ValueError, match="SHA-256") as error:
            mito.predict(ID, invalid, _plane())
        assert "private-file" not in str(error.value)


def test_per_profile_pixel_limit(monkeypatch, pinned):
    monkeypatch.setattr(mito, "MODELS", {ID: replace(pinned, max_pixels=128 * 128)})
    with pytest.raises(ValueError, match="uint8"):
        mito.predict(ID, DATA, _plane(128, 129))


def test_every_native_coordinate_recovered_once_even_at_odd_seams():
    for length in range(mito.MIN_SIDE, mito.MAX_SIDE + 1):
        padding, plan = mito._axis(length)
        line = np.arange(length)
        padded = np.pad(line, padding, mode="symmetric")
        visits = np.zeros(length, int)
        for start, dest, local in plan:
            tile = padded[start : start + 656]
            assert len(tile) == 656
            np.testing.assert_array_equal(tile[local], line[dest])
            visits[dest] += 1
        assert (visits == 1).all()
        if length >= 656:
            assert padding == (40, 40) and len(plan) == 2
            assert plan[0][1].stop == length // 2
        else:
            assert len(plan) == 1 and padding[1] - padding[0] in (0, 1)


def test_uint8_scaling_mirror_edge_and_single_sigmoid_on_odd_rectangle(monkeypatch, pinned):
    torch = pytest.importorskip("torch")
    original = _plane()[:, ::-1]
    source = original.copy()
    original.setflags(write=False)
    expected = np.pad(source, ((200, 200), (200, 201)), mode="symmetric")

    def build(checkpoint, check):
        assert checkpoint is DATA

        def forward(x):
            assert x.device.type == "cpu" and x.dtype == torch.float32
            assert torch.is_inference_mode_enabled() and torch.get_num_threads() == 1
            assert not torch.is_autocast_enabled("cpu")
            np.testing.assert_array_equal(x.numpy(), expected[None, None].astype(np.float32) / 255)
            return x * 3 - 2

        return forward

    monkeypatch.setattr(graph, "network", build)
    out = mito.predict(ID, DATA, original)
    assert set(out) == {"mitochondria"}
    scores = out["mitochondria"]
    assert scores.dtype == np.float32 and scores.shape == source.shape
    np.testing.assert_allclose(scores, expit(source.astype(float) / 255 * 3 - 2), rtol=0, atol=1e-7)
    np.testing.assert_array_equal(original, source)


def test_two_axis_stitch_discards_outer_half_of_overlap(monkeypatch, pinned):
    torch = pytest.importorskip("torch")
    seen = []
    raw = _plane(701, 1024)
    padded = np.pad(raw, 40, mode="symmetric")

    def evaluate(x):
        y, col = [(0, 0), (0, 448), (125, 0), (125, 448)][len(seen)]
        expected = padded[y : y + 656, col : col + 656].astype(np.float32) / 255
        np.testing.assert_array_equal(x[0, 0].numpy(), expected)
        seen.append((y, col))
        return torch.full_like(x, len(seen) - 2)

    monkeypatch.setattr(graph, "network", lambda *_: evaluate)
    scores = mito.predict(ID, DATA, raw)["mitochondria"]
    assert len(seen) == 4
    y, x = np.ogrid[:701, :1024]
    expected = (y >= 350) * 2 + (x >= 512) - 1
    np.testing.assert_allclose(scores, expit(expected), atol=1e-7, rtol=0)


def test_incomplete_crop_coverage_fails_closed(monkeypatch, pinned):
    pytest.importorskip("torch")
    monkeypatch.setattr(graph, "network", lambda *_: lambda x: x)
    axis = mito._axis
    monkeypatch.setattr(mito, "_axis", lambda n: (axis(n)[0], axis(n)[1][:1]))
    with pytest.raises(ValueError, match="foreground scores"):
        mito.predict(ID, DATA, _plane(700, 255))


@pytest.mark.parametrize("reason", ["type", "dtype", "shape", "inf", "nan", "cancel", "raise"])
def test_failed_tiles_restore_cpu_and_never_return_partial_scores(monkeypatch, pinned, reason):
    torch = pytest.importorskip("torch")
    calls = []

    def forward(x):
        calls.append(True)
        if len(calls) == 1:
            return x
        if reason == "type":
            return None
        if reason == "dtype":
            return x.double()
        if reason == "shape":
            return x[..., :-1]
        if reason in {"inf", "nan"}:
            return x.fill_(float(reason))
        return x

    def cancel():
        if len(calls) == 2 and reason == "raise":
            raise InterruptedError("revoked")
        return len(calls) == 2 and reason == "cancel"

    monkeypatch.setattr(graph, "network", lambda *_: forward)
    before = torch.get_num_threads()
    with pytest.raises(InterruptedError):
        mito.predict(ID, b"", _plane(), cancel_check=lambda: True)
    expected = InterruptedError if reason in ("cancel", "raise") else ValueError
    with pytest.raises(expected):
        mito.predict(ID, DATA, _plane(780, 713), cancel_check=cancel)
    assert len(calls) == 2 and torch.get_num_threads() == before
    assert not mito._LOCK.locked()


def test_reject_wrong_runtime_and_reentrant_prediction(monkeypatch, pinned):
    torch = pytest.importorskip("torch")
    with mito._LOCK, pytest.raises(ValueError, match="already running"):
        mito.predict(ID, DATA, _plane())
    monkeypatch.setattr(torch, "__version__", "unqualified")
    with pytest.raises(ValueError, match="pinned"):
        mito.predict(ID, DATA, _plane())
    assert not mito._LOCK.locked()


@pytest.mark.parametrize("size", [1, 2, 3])
def test_strip_convolution_matches_full_symmetric_or_bottom_right_padding(size):
    torch = pytest.importorskip("torch")
    f = torch.nn.functional
    original = torch.get_num_threads()
    try:
        torch.set_num_threads(1)
        image = torch.from_numpy(_plane(65, 51).astype(np.float32))[None, None]
        kernel = torch.arange(1, size * size + 1, dtype=torch.float32).reshape(1, 1, size, size)
        bias = torch.tensor([3.0])
        padded = f.pad(image, {1: (0, 0, 0, 0), 2: (0, 1, 0, 1), 3: (1, 1, 1, 1)}[size])
        expected = f.conv2d(padded, kernel, bias)
        visits = []
        result = graph._convolve(torch, image, kernel, bias, lambda: visits.append(1))
        torch.testing.assert_close(result, expected, rtol=0, atol=0)
        assert len(visits) == 3
    finally:
        torch.set_num_threads(original)


@pytest.mark.parametrize("expand", [True, False])
def test_decoder_strips_match_whole_feature_map_across_row_boundaries(expand):
    torch = pytest.importorskip("torch")
    f = torch.nn.functional
    before = torch.get_num_threads()
    try:
        torch.set_num_threads(1)
        x = torch.from_numpy(_plane(41, 23).astype(np.float32))[None, None]
        if expand:
            full = f.interpolate(x, scale_factor=2, mode="nearest")
            padded = f.pad(full, (0, 1, 0, 1))
            weight = torch.arange(4, dtype=torch.float32).reshape(1, 1, 2, 2)
            skip = None
        else:
            skip = x.flip(-1)
            padded = f.pad(torch.cat((skip, x), 1), (1, 1, 1, 1))
            weight = torch.arange(18, dtype=torch.float32).reshape(1, 2, 3, 3)
        actual = graph._convolve(torch, x, weight, None, lambda: None, expand=expand, skip=skip)
        torch.testing.assert_close(actual, f.conv2d(padded, weight), rtol=0, atol=0)
    finally:
        torch.set_num_threads(before)


def test_cancellation_inside_a_convolution_stops_before_next_strip():
    torch = pytest.importorskip("torch")
    x = torch.from_numpy(_plane(65, 64).astype(np.float32))[None, None]
    calls = []

    def stop():
        calls.append(True)
        if len(calls) == 2:
            raise InterruptedError("cancelled")

    with pytest.raises(InterruptedError, match="cancelled"):
        graph._convolve(torch, x, torch.ones((1, 1, 1, 1)), None, stop)
    assert len(calls) == 2


def test_weight_reader_rejects_nonfinite_and_negative_variance(monkeypatch):
    pytest.importorskip("torch")
    monkeypatch.setattr(graph, "_CONV", ((1, 1, 1, 0, 4),))
    monkeypatch.setattr(graph, "_NORM", ((8, 12, 16, 20),))
    for invalid in ((np.nan, 0, 1, 0, 0, 1), (1, 0, 1, 0, 0, -1)):
        with pytest.raises(ValueError, match="weights|variance"):
            graph.network(np.asarray(invalid, "<f4").tobytes(), lambda: None)
