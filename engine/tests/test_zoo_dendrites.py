import hashlib
import math
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest
from scipy.special import expit

from loci_engine import zoo_dendrites as d3
from loci_engine import zoo_dendrites_weights as weights

KEY = "deepd3-8f-mixed"


def _plane(shape=(129, 157), dtype=np.uint16):
    y, x = np.ogrid[: shape[0], : shape[1]]
    return ((y * 17 + x**2) % 973).astype(dtype)


def test_profiles_are_frozen_and_do_not_load_model_runtimes():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_dendrites import MODELS\n"
            "assert not {'torch', 'h5py', 'keras', 'tensorflow'} & sys.modules.keys()",
        ],
        check=True,
    )
    assert set(d3.MODELS) == {
        f"deepd3-{width}f-{scale}" for width in (8, 16, 32) for scale in ("mixed", "94nm")
    }
    assert len({m.sha256 for m in d3.MODELS.values()}) == 6
    assert len({m.artifact_id for m in d3.MODELS.values()}) == 6
    manifest = "\n".join(
        f"{key}|{p.filename}|{p.bytes}|{p.sha256}" for key, p in sorted(d3.MODELS.items())
    )
    assert hashlib.sha256(manifest.encode()).hexdigest() == (
        "2293637b6196f8a2e278fd9f43e5c9f27c63c1f49bdd62e0fb372a6dd2a164ec"
    )
    for key, profile in d3.MODELS.items():
        fixed = key.endswith("-94nm")
        assert profile.profile_id == key and profile.terms == "CC-BY-4.0"
        assert profile.version == "0.1.0" and len(bytes.fromhex(profile.sha256)) == 32
        assert profile.spacing_um == (0.094 if fixed else None)
        name = f"DeepD3_{profile.filters}F{'_94nm' if fixed else ''}.h5"
        assert profile.filename == name
        assert profile.url == f"https://zenodo.org/api/records/7590705/files/{name}/content"
        assert profile.rdf_url == "https://zenodo.org/records/7590705"
        assert profile.bytes == {8: 2_461_672, 16: 8_969_496, 32: 34_978_216}[profile.filters]
        with pytest.raises(FrozenInstanceError):
            profile.sha256 = ""
    with pytest.raises(TypeError):
        d3.MODELS["unknown"] = d3.MODELS[KEY]
    for invalid in (None, [], "DeepD3_8F.h5", "deepd3"):
        with pytest.raises(ValueError, match="Unknown"):
            d3.predict(invalid, b"", _plane())


@pytest.mark.parametrize(
    "image",
    [
        None,
        _plane((127, 256)),
        _plane((2049, 128)),
        _plane((1025, 1024)),
        np.zeros((128, 128, 3), np.uint8),
        np.zeros((1, 128, 128), np.uint16),
        _plane(dtype=np.int16),
        _plane(dtype=np.float64),
        _plane(dtype=bool),
        _plane(dtype=complex),
        np.ma.array(_plane(), mask=False),
        np.full((128, 128), 1, np.uint8),
        np.full((128, 128), np.nan, np.float32),
        np.full((128, 128), -np.inf, np.float32),
        np.tile([-np.finfo(np.float32).max, np.finfo(np.float32).max], (128, 64)),
    ],
)
def test_invalid_input_rejected_before_weight_access(image):
    with pytest.raises(ValueError, match="DeepD3 needs"):
        d3.predict(KEY, b"", image)
    assert not d3._LOCK.locked()


@pytest.mark.parametrize("dtype", [np.uint8, np.uint16, np.float32])
@pytest.mark.parametrize("shape", [(128, 128), (128, 155), (163, 160), (129, 157)])
def test_whole_plane_normalization_and_trailing_reflection(dtype, shape):
    image = _plane(shape, dtype)[:, ::-1]
    if dtype == np.float32:
        image -= np.float32(550.7)
    original = image.copy()
    image.setflags(write=False)
    out = d3._normalize(image)
    source = (original - original.min()) / np.ptp(original) * 2 - 1
    h, w = shape
    iy, ix = np.ogrid[: h + (-h % 32), : w + (-w % 32)]
    expected = source[np.minimum(iy, 2 * h - 2 - iy), np.minimum(ix, 2 * w - 2 - ix)]
    np.testing.assert_array_equal(out, expected.astype(np.float32), strict=True)
    assert out.min() == -1 and out.max() == 1
    np.testing.assert_array_equal(image, original)
    assert not np.shares_memory(out, image)


def test_all_windows_keep_complete_context_and_pooling_phase():
    for length in range(d3.MIN_SIDE, d3.MAX_SIDE + 1, 32):
        seen = np.zeros(length, np.uint8)
        for src, keep, dest in d3._windows(length):
            assert 0 <= src.start < src.stop <= length
            assert src.start % 16 == src.stop % 16 == 0
            assert src.stop - src.start <= 320
            # Trace the extreme dependencies backwards through both decoder
            # convolutions and upsampling, the latent conv and four encoder levels.
            lo, hi = dest.start, dest.stop - 1
            for _ in range(4):
                lo, hi = (lo - 2) // 2, (hi + 2) // 2
            lo -= 1
            hi += 1
            for _ in range(4):
                lo, hi = 2 * lo - 2, 2 * hi + 3
            assert src.start <= max(0, lo) and src.stop > min(hi, length - 1)
            indices = np.arange(length)
            np.testing.assert_array_equal(indices[src][keep], indices[dest])
            seen[dest] += 1
        np.testing.assert_array_equal(seen, 1)


def test_layout_is_bounded_nonoverlapping_and_fixed():
    # Includes the slot names, so a swap of two same-shape vectors is detected.
    reviewed = {
        8: "67500d5f9e8d34028155cbd80b72463207f596a69e7080f258698346da55cb79",
        16: "7e2bfafc2100c9621e8ee425e32f3007196c7ee8f615924bb1d7f9bd48342ce5",
        32: "602ab6451849a12717e1a49fe3b8b3539c4ac9aa540b281e5463fe1d5777c0dc",
    }
    for spec in d3.MODELS.values():
        layout = list(weights.layout(spec.filters))
        assert len(layout) == len({(layer, field) for layer, field, *_ in layout}) == 133
        text = "\n".join(f"{n}|{key}|{shape}|{p}" for n, key, shape, p in layout)
        assert hashlib.sha256(text.encode()).hexdigest() == reviewed[spec.filters]
        spans = sorted((p, p + 4 * math.prod(shape)) for _, _, shape, p in layout)
        end = 0
        for start, stop in spans:
            assert end <= start < stop <= spec.bytes and start % 4 == 0
            end = stop
        assert {layer for layer, key, *_ in layout if key == "bias"} == {"dendrites", "spines"}


def test_wrong_bytes_never_reach_tensor_reader(monkeypatch):
    monkeypatch.setattr(np, "frombuffer", lambda *a, **k: pytest.fail("No tensor access"))
    spec = d3.MODELS[KEY]
    data = b"\0" * spec.bytes
    for wrong in (None, "file.h5", bytearray(data), memoryview(data), data, data[1:], data + b"!"):
        with pytest.raises(ValueError, match="size and SHA-256"):
            d3.predict(KEY, wrong, _plane())


def _fixture(monkeypatch, mutate):
    model = d3.MODELS[KEY]
    content = bytearray(model.bytes)
    for name, field, shape, offset in weights.layout(model.filters):
        array = np.frombuffer(content, "<f4", math.prod(shape), offset).reshape(shape)
        mutate(name, field, array)
    spec = replace(model, sha256=hashlib.sha256(content).hexdigest())
    monkeypatch.setattr(d3, "MODELS", {KEY: spec})
    return bytes(content)


@pytest.mark.parametrize("field, bad", [("kernel", np.nan), ("moving_variance", -1)])
def test_corrupt_numeric_state_fails_closed(monkeypatch, field, bad):
    def corrupt(name, param, array):
        if name.startswith("spines_dec_layer1_conv2") and param == field:
            array.flat[-1] = bad

    content = _fixture(monkeypatch, corrupt)
    with pytest.raises(ValueError, match="numerical weights"):
        d3.predict(KEY, content, _plane())


def test_signed_skip_path_residual_bn_swish_and_decoder_order(monkeypatch):
    torch = pytest.importorskip("torch")

    def route(name, field, array):
        # Only the input -> projected skip -> last decoder pair -> head path is active.
        if name == "enc_layer0_identity":
            array[0, 0, 0, 0] = 1
        if "_dec_layer1_conv" in name:
            if field == "kernel":
                # First skip comes after 2*8 channels of upsampled latent features.
                array[1, 1, 16 if name.endswith("conv1") else 0, 0] = 1
            elif field == "gamma":
                array[0] = 0.25
            elif field == "moving_variance":
                array[0] = 0.015
        if name in ("dendrites", "spines"):
            if field == "kernel":
                array[0, 0, 0, 0] = 1 if name == "dendrites" else -2
            else:
                array[0] = 0.25

    content = _fixture(monkeypatch, route)
    image = _plane((131, 331))[:, ::-1]
    original = image.copy()
    image.setflags(write=False)
    x = (original - original.min()) / np.ptp(original) * 2 - 1
    x = x * expit(x)
    for _ in range(2):
        x = x * 0.25 / np.sqrt(0.015 + 0.001)
        x = x * expit(x)
    previous = torch.get_num_threads()
    actual = d3.predict(KEY, content, image)
    assert torch.get_num_threads() == previous and not d3._LOCK.locked()
    assert list(actual) == ["dendrite", "spine"]
    for key, coeff in (("dendrite", 1), ("spine", -2)):
        out = actual[key]
        assert out.shape == image.shape and out.dtype == np.float32
        assert out.flags.owndata and out.flags.c_contiguous
        np.testing.assert_allclose(out, expit(coeff * x + 0.25), atol=3e-7, rtol=0)
    np.testing.assert_array_equal(image, original)
    assert not np.shares_memory(*actual.values())


def test_forward_uses_snapshot_even_if_original_changes_during_loading(monkeypatch):
    torch = pytest.importorskip("torch")
    raw = _plane()
    expected = d3._normalize(raw)[:129, :157]

    def load(*args):
        raw.fill(0)
        raw.shape = (157, 129)
        return {}

    monkeypatch.setattr(weights, "read_state", load)
    monkeypatch.setattr(d3, "_forward", lambda t, state, x, check: torch.cat((x, -x), dim=1))
    scores = d3.predict(KEY, b"", raw)
    np.testing.assert_allclose(scores["dendrite"], expit(expected), atol=1e-7, rtol=0)
    np.testing.assert_allclose(scores["spine"], expit(-expected), atol=1e-7, rtol=0)


@pytest.mark.parametrize("reason", ["dtype", "shape", "inf", "cancel", "raise", "runtime"])
def test_late_failure_aborts_and_restores_cpu(monkeypatch, reason):
    torch = pytest.importorskip("torch")
    called = []

    def forward(runtime, state, tile, check):
        assert runtime.is_inference_mode_enabled() and runtime.get_num_threads() == 1
        assert tile.dtype == torch.float32 and tile.device.type == "cpu"
        called.append(1)
        if reason == "shape":
            return tile
        logits = torch.cat([tile, -tile], dim=1)
        if reason == "dtype":
            return logits.double()
        if reason == "inf":
            logits[0, 1, -1, -1] = torch.inf
        return logits

    def cancel():
        if called and reason == "raise":
            raise InterruptedError("Revoked")
        return bool(called) and reason == "cancel"

    monkeypatch.setattr(weights, "read_state", lambda *args: {})
    monkeypatch.setattr(d3, "_forward", forward)
    if reason == "runtime":
        monkeypatch.setattr(d3, "TORCH_GIT", "different")
    previous = torch.get_num_threads()
    exc = InterruptedError if reason in ("cancel", "raise") else ValueError
    with pytest.raises(exc):
        d3.predict(KEY, b"", _plane((131, 349)), cancel_check=cancel)
    assert called == ([] if reason == "runtime" else [1])
    assert not d3._LOCK.locked() and torch.get_num_threads() == previous


def test_busy_or_cancelled_before_inference(monkeypatch):
    with d3._LOCK, pytest.raises(ValueError, match="already running"):
        d3.predict(KEY, b"", _plane())
    with pytest.raises(InterruptedError, match="cancelled"):
        d3.predict(KEY, b"", _plane(), cancel_check=lambda: True)
    content = _fixture(monkeypatch, lambda *args: None)
    calls = []

    def cancel_loading():
        calls.append(1)
        return len(calls) == 20

    with pytest.raises(InterruptedError, match="cancelled"):
        d3.predict(KEY, content, _plane(), cancel_check=cancel_loading)
    assert len(calls) == 20 and not d3._LOCK.locked()
