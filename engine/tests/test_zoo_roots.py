"""Offline contract tests. The public checkpoint is only needed for verify_root_foundation.py."""

import hashlib
import importlib.util
from collections import OrderedDict
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest

from loci_engine import zoo_roots as roots
from loci_engine import zoo_roots_network as network

ID = "root-foundation-mobilesam"
DATA = b"offline checkpoint stand-in"


@pytest.fixture
def rgb():
    y, x = np.indices((257, 602))
    image = np.stack((x, y, 3 * x + y), axis=-1).astype(np.uint8)[:, ::2]
    image.setflags(write=False)
    return image


@pytest.fixture
def pinned(monkeypatch):
    spec = replace(roots.MODEL, bytes=len(DATA), sha256=hashlib.sha256(DATA).hexdigest())
    monkeypatch.setattr(roots, "MODEL", spec)
    return spec


def test_one_fixed_all_in_checkpoint():
    m = roots.MODEL
    assert (m.profile_id, m.version, m.terms) == (ID, "1.0.0", "CC-BY-4.0")
    assert m.filename == "mb_sam_vit_t_foundation_allin_pretrained_checkpoint_best.pth"
    assert m.url == f"https://zenodo.org/api/records/20180274/files/{m.filename}/content"
    assert (m.bytes, m.sha256) == (
        40_747_868,
        "a9c34bd8313d8c2792c98963205bbfd66ea34f8a73658f5ca797cb232823b48b",
    )
    with pytest.raises(FrozenInstanceError):
        m.bytes = 0
    for other in ("root-foundation", "root-foundation-mobilesam ", None, []):
        with pytest.raises(ValueError, match="Unknown"):
            roots.predict(other, b"", None)


def test_only_one_native_rgb_field_before_weights(rgb):
    for image in (
        None,
        rgb[..., 0],
        rgb.transpose(2, 0, 1),
        rgb[None],
        np.pad(rgb, ((0, 0), (0, 0), (0, 1))),
        rgb[:255],
        rgb[:, :255],
        np.zeros((256, 1025, 3), "u1"),
        np.zeros((1025, 256, 3), "u1"),
        np.ma.array(rgb, mask=False),
        rgb.astype(np.uint16),
        rgb.astype(np.float32),
        np.broadcast_to(np.array([10, 20, 30], "u1"), rgb.shape),
    ):
        with pytest.raises(ValueError, match="RGB|nonconstant"):
            roots.predict(ID, b"", image)
    edges = np.zeros((256, 1024, 3), "u1")
    edges[-1, -1] = 1
    np.testing.assert_array_equal(roots._snapshot(edges), edges)


def test_digest_and_runtime_fail_before_deserialization(pinned, rgb, monkeypatch):
    torch = pytest.importorskip("torch")
    monkeypatch.setattr(torch, "load", lambda *a, **kw: pytest.fail("unverified load"))
    for wrong in (
        DATA[:-1],
        DATA + b"!",
        DATA[:-1] + b"!",
        bytearray(DATA),
        memoryview(DATA),
        None,
    ):
        with pytest.raises(ValueError, match="SHA-256"):
            roots.predict(ID, wrong, rgb)
    with monkeypatch.context() as patch:
        patch.setenv("TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD", "1")
        with pytest.raises(ValueError, match="restricted"):
            roots.predict(ID, DATA, rgb)
    monkeypatch.setattr(torch.version, "git_version", "unknown")
    with pytest.raises(ValueError, match="pinned CPU"):
        roots.predict(ID, DATA, rgb)


def test_strict_tensor_inventory_and_values(monkeypatch):
    torch = pytest.importorskip("torch")
    params = OrderedDict((f"model._orig_mod.{i}", torch.zeros(1)) for i in range(438))
    name = "model._orig_mod.sample.bn.running_var"
    params[name] = torch.ones(1)

    def read():
        return roots._state(params, lambda: None)

    with pytest.raises(ValueError, match="layout"):
        read()
    layout = "".join(f"{key} (1,) torch.float32\n" for key in params)
    monkeypatch.setattr(roots, "_SCHEMA", hashlib.sha256(layout.encode()).hexdigest())
    assert read()["sample.bn.running_var"].item() == 1
    for bad in (
        torch.full((1,), float("nan")),
        torch.full((1,), float("inf")),
        -torch.ones(1),
        torch.ones(1, dtype=torch.float64),
        torch.zeros(1, requires_grad=True),
        torch.ones(2)[1:],
        torch.ones(1, 1),
        torch.ones(589_825),
        torch.empty(0),
        np.ones(1),
    ):
        params[name] = bad
        with pytest.raises(ValueError, match="tensor"):
            read()
    params.pop(name)
    with pytest.raises(ValueError, match="structure"):
        read()


@pytest.fixture
def mocked_load(pinned, monkeypatch):
    torch = pytest.importorskip("torch")
    sentinel = object()

    def restricted(stream, *, weights_only, map_location):
        assert weights_only is True and map_location == "cpu" and stream.read() == DATA
        assert torch.get_num_threads() == 1 and torch.is_inference_mode_enabled()
        assert not torch.is_autocast_enabled("cpu")
        return sentinel

    monkeypatch.setattr(torch, "load", restricted)
    monkeypatch.setattr(roots, "_state", lambda state, check: state)
    return sentinel


def test_odd_padding_rgb_order_and_bilinear_crop(mocked_load, rgb, monkeypatch):
    import torch

    before = rgb.copy()
    y, x = np.ogrid[:256, :256]
    ramp = (2 * y - x) / 64 - 2

    def forward(tile, state, check):
        assert state is mocked_load
        assert tile.shape == (1, 3, 1024, 1024) and tile.dtype == torch.float32
        # Odd differences leave one more black pixel at bottom and right.
        source = np.pad(before, ((383, 384), (361, 362), (0, 0))).astype("f") / 255
        source -= np.array([0.485, 0.456, 0.406], "f")
        source /= np.array([0.229, 0.224, 0.225], "f")
        np.testing.assert_array_equal(tile[0].numpy(), source.transpose(2, 0, 1))
        return torch.tensor(ramp, dtype=torch.float32)[None, None]

    monkeypatch.setattr(network, "forward", forward)
    result = roots.predict(ID, DATA, rgb)
    assert set(result) == {"foreground"}
    scores = result["foreground"]
    assert scores.shape == before.shape[:2] and scores.dtype == np.float32
    # Bilinear interpolation of a plane at half-pixel centres has an analytic inverse.
    y, x = np.ogrid[383:640, 361:662]
    mapped_y, mapped_x = (y + 0.5) / 4 - 0.5, (x + 0.5) / 4 - 0.5
    expected = 1 / (1 + np.exp(-((2 * mapped_y - mapped_x) / 64 - 2)))
    np.testing.assert_allclose(scores, expected, atol=1e-7, rtol=1e-7)
    np.testing.assert_array_equal(rgb, before)
    assert not np.shares_memory(rgb, scores)


@pytest.mark.parametrize("failure", ["cancel", "expired", "shape", "dtype", "nan", "inf"])
def test_refuses_incomplete_or_invalid_outputs(mocked_load, rgb, monkeypatch, failure):
    import torch

    entered = False
    previous = torch.get_num_threads()

    def check():
        if entered and failure == "expired":
            raise PermissionError("Grant expired")
        return entered and failure == "cancel"

    def forward(tile, state, guard):
        nonlocal entered
        entered = True
        guard()
        if failure == "shape":
            return tile
        if failure == "dtype":
            return torch.zeros((1, 1, 256, 256), dtype=torch.uint8)
        logits = torch.zeros((1, 1, 256, 256))
        logits[0, 0, 0, 0] = float(failure)  # Invalid even outside the returned crop.
        return logits

    monkeypatch.setattr(network, "forward", forward)
    expected = {"cancel": InterruptedError, "expired": PermissionError}.get(failure, ValueError)
    with pytest.raises(expected):
        roots.predict(ID, DATA, rgb, cancel_check=check)
    assert entered and not roots._LOCK.locked() and previous == torch.get_num_threads()


def test_busy_and_initial_cancel(rgb):
    with roots._LOCK, pytest.raises(ValueError, match="already running"):
        roots.predict(ID, b"", rgb)
    with pytest.raises(InterruptedError):
        roots.predict(ID, b"", rgb, cancel_check=lambda: True)


def test_decoder_fourier_axes_and_channel_normalization():
    torch = pytest.importorskip("torch")
    positions = network._positions(torch.eye(2).repeat(1, 64))
    for i, j in ((0, 63), (36, 21), (63, 0)):
        xy = (np.array([j, i]) + 0.5) / 32 - 1
        phase = 2 * np.pi * np.tile(xy, 64)
        expected = np.concatenate([np.sin(phase), np.cos(phase)])
        np.testing.assert_allclose(positions[0, i * 64 + j].numpy(), expected, atol=5e-7)
    x = torch.arange(42).float().reshape(1, 3, 2, 7)
    scale, offset = torch.arange(3).float(), torch.ones(3)
    ref = torch.nn.functional.layer_norm(x.permute(0, 2, 3, 1), [3], scale, offset, eps=1e-6)
    torch.testing.assert_close(network._channel_norm(x, scale, offset), ref.permute(0, 3, 1, 2))


def test_prompt_free_decoder_matches_verified_sam_without_external_weights():
    torch = pytest.importorskip("torch")
    if importlib.util.find_spec("segment_anything") is None:
        pytest.skip("Optional SAM reference unavailable")
    from loci_engine import microsam_prompt, microsam_tiny

    microsam_prompt._sam_source()
    with torch.inference_mode(), torch.random.fork_rng(devices=[]):
        torch.random.default_generator.manual_seed(245)
        sam = microsam_tiny.build_tiny_sam().eval()
        features = torch.randn((1, 256, 64, 64), device="cpu")
        sparse, dense = sam.prompt_encoder(None, None, None)
        expected, _ = sam.mask_decoder(
            features, sam.prompt_encoder.get_dense_pe(), sparse, dense, False
        )
        actual = network._decode(features, sam.state_dict(), lambda: None)
        torch.testing.assert_close(actual, expected, atol=2e-6, rtol=2e-6)
