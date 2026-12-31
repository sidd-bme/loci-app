"""Offline Hu profile contracts. The genuine replay is scripts/qa/verify_enteric.py."""

from __future__ import annotations

import hashlib
import io
from dataclasses import FrozenInstanceError, replace
from zipfile import ZipFile

import numpy as np
import pytest

from loci_engine import instanseg_backend as runtime
from loci_engine import zoo_enteric as hu
from loci_engine import zoo_enteric_network as graph

MODEL = hu.MODELS[hu.HU]


def _plane():
    return np.arange(128 * 181, dtype=np.uint16).reshape(128, 181)


def _check():
    pass


def test_only_the_hu_model_is_registered():
    assert list(hu.MODELS) == ["enteric-hu-v4-1"]
    assert MODEL.url == (
        "https://zenodo.org/api/records/15314214/files/2D_enteric_neuron.bioimage.io.model.zip/content"
    )
    assert MODEL.rdf_url == "https://zenodo.org/records/15314214"
    assert MODEL.version == "v4.1" and MODEL.outputs == ("labels",)
    assert MODEL.terms == "BSD-3-Clause (model RDF), CC-BY-4.0 (Zenodo deposit)"
    assert MODEL.bytes == 92_479_474
    assert MODEL.sha256 == "fa89975f04605ac2bdfc99c6e287030b28d8aa8615dd0d73ae83624d0e64c9ef"
    assert MODEL.member_sha256 == "24899e4ffa59ac532da3356e8ea7cc21d4759d17e0e444a01b0d82b320cfe610"
    assert MODEL.spacing_um is None
    assert (MODEL.min_side, MODEL.max_side, MODEL.max_pixels) == (128, 1024, 1_048_576)
    with pytest.raises(FrozenInstanceError):
        MODEL.sha256 = "0" * 64
    with pytest.raises(TypeError):
        hu.MODELS["other"] = MODEL
    for wrong in ("enteric-ganglia", MODEL.artifact_id, None, []):
        with pytest.raises(ValueError, match="Unknown"):
            hu.predict(wrong, b"", _plane())


@pytest.fixture
def fixture_archive():
    payload = b"only the pinned member"
    output = io.BytesIO()
    with ZipFile(output, "w") as archive:
        archive.writestr(MODEL.member, payload)
        archive.writestr("unused", b"other data")
    data = output.getvalue()
    model = replace(
        MODEL,
        bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        member_bytes=len(payload),
        member_sha256=hashlib.sha256(payload).hexdigest(),
    )
    return model, data, payload


def test_validate_snapshot_before_parsing_and_pin_internal_member(monkeypatch, fixture_archive):
    model, data, payload = fixture_archive
    assert hu._weights(model, data) == payload
    with pytest.raises(ValueError, match="size"):
        hu._weights(replace(model, member_bytes=len(payload) - 1), data)
    with pytest.raises(ValueError, match="weight SHA-256"):
        hu._weights(replace(model, member_sha256="a" * 64), data)
    with pytest.raises(ValueError, match="weight SHA-256"):
        graph.network(None, payload, _check)
    monkeypatch.setattr(hu, "ZipFile", lambda *_: pytest.fail("opened unverified ZIP"))
    for wrong in (data[1:], data[::-1], data + b"x", memoryview(data), bytearray(data), "path"):
        with pytest.raises(ValueError, match="archive size and SHA-256"):
            hu._weights(model, wrong)


@pytest.mark.parametrize(
    "image",
    [
        None,
        np.zeros((127, 130), np.uint16),
        np.zeros((128, 1025), np.uint16),
        np.zeros((256, 256, 3), np.uint8),
        np.zeros((3, 256, 256), np.uint8),
        np.zeros((128, 128), np.float32),
        np.ma.array(_plane()),
        _plane().astype(bool),
        _plane().astype(np.int16),
        _plane().astype(np.float64),
        _plane().astype(">u2"),
        np.full((128, 128), np.inf, np.float32),
        np.full((128, 128), np.nan, np.float32),
    ],
)
def test_refuse_invalid_field_before_checkpoint(image):
    with pytest.raises(ValueError, match="YX plane|contrast|finite"):
        hu.predict(hu.HU, b"", image)


def test_refuse_spikes_without_contrast_and_nonfinite_normalization():
    plane = np.zeros((128, 128), np.float32)
    plane[0, 0] = np.finfo(np.float32).max
    with pytest.raises(ValueError, match="contrast"):
        hu._normalize(MODEL, plane)
    plane[1:20] = 0.01
    with pytest.raises(ValueError, match="range"):
        hu._normalize(MODEL, plane)


@pytest.mark.parametrize("dtype", [np.uint8, np.uint16, np.float32])
def test_jdll_rank_scaling_preserves_unclipped_tails_and_source(dtype):
    raw = _plane().astype(dtype)[:, ::-1]
    raw.setflags(write=False)
    before = raw.copy()
    # Zero-based order statistics for 23,168 samples.
    lo, hi = np.sort(raw.ravel()).astype(np.float64)[[231, 23121]]
    expected = ((raw.astype(np.float64) - lo) / (hi - lo + 1e-6)).astype(np.float32)
    normalized = hu._normalize(MODEL, raw)
    np.testing.assert_array_equal(normalized, expected)
    np.testing.assert_array_equal(raw, before)
    if dtype != np.uint8:
        assert normalized.min() < 0 and normalized.max() > 1


def test_all_core_sizes_and_odd_far_edge_alignment():
    assert hu._axis(188) == (176, [(0, 12), (12, 176)])
    assert hu._axis(209) == (208, [(0, 1), (1, 208)])
    for length in range(128, 1025):
        size, parts = hu._axis(length)
        assert 128 <= size <= 256 and size % 16 == 0
        assert len(parts) <= 4
        position = 0
        for start, length_here in parts:
            assert position == start and 0 < length_here <= size
            position += length_here
        assert position == length == parts[-1][0] + size


def _core(h, w):
    return np.zeros((97, (h + 1) // 2, (w + 1) // 2), np.float32)


def _put(core, y, x, score=0.8, radius=8):
    core[0, y, x] = score
    core[1:, y, x] = radius


def test_native_centres_global_suppression_and_border_with_odd_tile_start():
    # The first centre at x=62 and the higher-scoring x=65 cross the seam.
    left, right = _core(128, 65), _core(128, 128)
    _put(left, 25, 31)
    _put(right, 25, 0, 0.9)
    _put(left, 0, 8, 0.99)
    _put(right, 63, 16, 0.99)
    _put(right, 30, 63, 0.99)
    _put(left, 20, 12, np.float32(hu.PROBABILITY))
    _put(right, 32, 25, 0.76)
    _put(left, 32, 10, 0.76)
    tiles = [(0, 0, 128, 65, left), (0, 65, 128, 128, right)]
    labels = hu._instances(tiles, (128, 193), _check)
    assert labels.dtype == np.uint32 and labels.shape == (128, 193)
    assert set(np.unique(labels)) == {0, 1, 2, 3}
    assert labels[50, 57] == labels[50, 73] == 1
    assert labels[50, 56] == labels[50, 74] == 0
    assert labels[64, 20] == 2 and labels[64, 115] == 3
    np.testing.assert_array_equal(labels, hu._instances(reversed(tiles), (128, 193), _check))


def test_no_candidates_and_reject_excess_work(monkeypatch):
    core = _core(128, 128)
    tiles = [(0, 0, 128, 128, core)]
    assert not hu._instances(tiles, (128, 128), _check).any()
    _put(core, 8, 8, radius=129)
    with pytest.raises(ValueError, match="radius"):
        hu._instances(tiles, (128, 128), _check)
    _put(core, 8, 8)
    monkeypatch.setattr(hu, "MAX_BOX_PIXELS", 64)
    with pytest.raises(ValueError, match="polygon budget"):
        hu._instances(tiles, (128, 128), _check)
    monkeypatch.setattr(hu, "MAX_PROPOSALS", 0)
    with pytest.raises(ValueError, match="Too many"):
        hu._instances(tiles, (128, 128), _check)


def test_locked_single_thread_cpu_and_last_tile_ownership(monkeypatch, fixture_archive):
    torch = pytest.importorskip("torch")
    model, data, payload = fixture_archive
    monkeypatch.setattr(hu, "MODELS", {hu.HU: model})
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: (torch, {}))
    raw = _plane()
    before = raw.copy()
    scaled = np.pad(hu._normalize(model, raw), 96, mode="symmetric")
    previous = (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled())
    calls = []

    def build(lib, snapshot, check):
        assert lib is torch and snapshot == payload

        def forward(t):
            assert t.device.type == "cpu" and t.dtype == torch.float32
            assert torch.get_num_threads() == 1 and torch.is_inference_mode_enabled()
            assert torch.are_deterministic_algorithms_enabled()
            assert not torch.is_autocast_enabled("cpu")
            x = (0, 5)[len(calls)]
            np.testing.assert_array_equal(t[0, 0].numpy(), scaled[:, x : x + 368])
            calls.append(x)
            out = torch.zeros(1, 97, 160, 184)
            # Same local centre on both tiles. Only the final one owns this area.
            _put(out[0].numpy(), 48 + 23, 48 + 30)
            return out

        return forward

    monkeypatch.setattr(hu, "network", build)
    result = hu.predict(hu.HU, data, raw)
    assert calls == [0, 5] and set(result) == {"labels"}
    labels = result["labels"]
    assert labels[46, 73] == 1 and labels[46, 56] == 0 and labels.max() == 1
    np.testing.assert_array_equal(before, raw)
    assert previous == (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled())


def test_invalid_heads_never_publish():
    torch = pytest.importorskip("torch")
    raw = _plane().astype(np.float32)
    for bad in (
        torch.ones((1, 33, 160, 184)),
        torch.zeros((1, 97, 160, 184), dtype=torch.float16),
        torch.tensor(float("nan")).expand(1, 97, 160, 184),
        torch.tensor(1.1).expand(1, 97, 160, 184),
    ):
        with pytest.raises(ValueError, match="network output"):
            next(hu._tiles(torch, raw, lambda _, bad=bad: bad, _check))


def test_cancellation_and_busy_lock_never_leak(monkeypatch, fixture_archive):
    model, data, _ = fixture_archive
    monkeypatch.setattr(hu, "MODELS", {hu.HU: model})
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        hu.predict(hu.HU, data, _plane())
    with pytest.raises(InterruptedError):
        hu.predict(hu.HU, data, _plane(), cancel_check=lambda: True)
    checks = iter([False, False, True])
    with pytest.raises(InterruptedError):
        hu.predict(hu.HU, data, _plane(), cancel_check=lambda: next(checks))
    assert not runtime._EXECUTION_LOCK.locked()
