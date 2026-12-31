import hashlib
import json
import math
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from scipy.special import expit

from loci_engine import zoo_phase as phase

KEY = "phase-pancreatic-unet"


def _field():
    y, x = np.ogrid[:576, :720]
    return (29 + (7 * y + x**2) % 187).astype(np.uint8)


def _repin(monkeypatch, payload):
    # Test the numerical path with isolated non-model bytes. No production override.
    modified = replace(phase.MODEL, sha256=hashlib.sha256(payload).hexdigest())
    monkeypatch.setattr(phase, "MODEL", modified)
    return bytes(payload)


def test_immutable_profile_matches_specialist_contract_without_runtime_import():
    from loci_engine.zoo_specialists import _profile

    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_phase import MODEL\n"
            "assert not {'torch', 'tensorflow', 'keras', 'h5py'} & sys.modules.keys()",
        ],
        check=True,
    )
    model = phase.MODEL
    profile = _profile(
        model,
        "phase",
        model.outputs,
        fixed_shape=model.shape,
        spacing_um=model.reference_spacing_um,
        dtypes=model.dtypes,
    )
    assert profile.id == KEY and profile.artifact_id == "discreet-rooster"
    assert profile.version == "v0" and profile.terms == "BSD-2-Clause"
    assert profile.kind == "specialist-maps-2d" and profile.outputs == ("foreground",)
    assert profile.fixed_shape == (576, 720) and profile.dtypes == ("uint8",)
    assert profile.spacing_um == (1.6, 1.6)
    assert profile.checkpoint.filename == model.filename == "keras_model.h5"
    assert profile.url == "https://zenodo.org/api/records/8186255/files/keras_model.h5/content"
    assert profile.reference.endswith("/discreet-rooster/files/rdf.yaml?version=v0")
    assert profile.checkpoint.size == 2_014_784
    assert profile.checkpoint.sha256 == (
        "4f9f5dd9bbb0eb71eae15928abe24dcbba951c525373f862d19f33ce52d035e4"
    )
    with pytest.raises(FrozenInstanceError):
        model.sha256 = ""


def test_native_field_only_without_repair_or_model_aliases():
    field = _field()
    for alias in (None, [], "discreet-rooster", "phase", KEY.upper()):
        with pytest.raises(ValueError, match="Unknown"):
            phase.predict(alias, b"", field)
    for image in (
        None,
        field.T,
        field[:-1],
        field[:, :-1],
        field[None],
        field[..., None],
        np.stack([field] * 3, axis=2),
        np.ma.array(field),
        field.astype(np.uint16),
        field.astype(np.float32),
    ):
        with pytest.raises(ValueError, match="YX uint8"):
            phase.predict(KEY, b"", image)
    with pytest.raises(ValueError, match="nonconstant"):
        phase.predict(KEY, b"", np.full_like(field, 127))


def test_fixed_numeric_ranges_are_disjoint_and_match_the_audited_layout():
    assert hashlib.sha256(repr(phase._LAYERS).encode()).hexdigest() == (
        "8e5b059664a1f68b89b6f641a0acdf2bd99d21c8a90ca5701e0a9660de8c8b26"
    )
    spans = []
    for _, k, ins, outs, kernel, bias in phase._LAYERS:
        spans.extend(((kernel, kernel + 4 * k * k * ins * outs), (bias, bias + 4 * outs)))
    assert len(spans) == 36 and sum(b - a for a, b in spans) == 481745 * 4
    previous = 0
    for start, end in sorted(spans):
        assert previous <= start < end <= phase.MODEL.bytes
        previous = end


def test_reject_mutable_truncated_and_corrupt_data_before_tensor_read(monkeypatch):
    payload = _repin(monkeypatch, bytes(phase.MODEL.bytes))
    field = _field()
    monkeypatch.setattr(np, "frombuffer", lambda *a, **k: pytest.fail("premature weight read"))
    for bad in (None, bytearray(payload), memoryview(payload), payload[1:], payload[:-1] + b"!"):
        with pytest.raises(ValueError, match="SHA-256"):
            phase.predict(KEY, bad, field)


@pytest.mark.parametrize("offset", [1231976, 1229736])
def test_reject_nonfinite_transposed_kernel_or_head_bias(monkeypatch, offset):
    payload = bytearray(phase.MODEL.bytes)
    np.frombuffer(payload, "<f4", 1, offset)[0] = np.nan
    with pytest.raises(ValueError, match="Non-finite"):
        phase.predict(KEY, _repin(monkeypatch, payload), _field())


def test_cancel_before_loading_and_during_read_or_busy_worker(monkeypatch):
    from loci_engine import instanseg_backend as runtime

    with pytest.raises(InterruptedError):
        phase.predict(None, b"", None, cancel_check=lambda: True)
    payload = _repin(monkeypatch, bytes(phase.MODEL.bytes))
    calls = iter([False, False, True])
    with pytest.raises(InterruptedError):
        phase.predict(KEY, payload, _field(), cancel_check=lambda: next(calls))
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        phase.predict(KEY, payload, _field())


def test_registered_score_elu_pool_skip_order_and_transpose_orientation(monkeypatch):
    torch = pytest.importorskip("torch")
    payload = bytearray(phase.MODEL.bytes)
    block = np.array([[0.125, 0.25], [0.5, 0.75]])
    # Trace one displaced scalar through all scales. The decoder reads channel
    # one after each linear transpose, plus channel zero of the second (skip) half.
    for i, k, ins, outs, offset, bias_offset in phase._LAYERS:
        shape = (k, k, outs, ins) if i in (21, 22, 23) else (k, k, ins, outs)
        w = np.frombuffer(payload, "<f4", math.prod(shape), offset).reshape(shape)
        b = np.frombuffer(payload, "<f4", outs, bias_offset)
        if i == 105:
            w[2, 0, 0, 0], b[0] = 1, -0.5
        elif i == 106:
            w[1, 1, 0, 0], b[0] = 1, 0.625
        elif i in (21, 22, 23):
            w[:, :, 1, 0], b[1] = block, -0.75
        elif i in (113, 115, 117):
            w[1, 1, 1, 0], w[1, 1, ins // 2, 0], b[0] = 1, 0.25, 0.875
        elif i == 119:
            w[0, 0, 0, 0], b[0] = -2, 0.125
        else:
            w[1, 1, 0, 0] = 1
    raw = _field()[:, ::-1]
    raw.flags.writeable = False
    original = raw.copy()
    x = np.zeros(phase.SHAPE)
    x[:-1, 1:] = (raw[1:, :-1].astype(float) - raw.min()) / (np.ptp(raw) + 1e-6)
    x -= 0.5
    x = np.where(x < 0, np.expm1(x), x) + 0.625
    skips = []
    for _ in range(3):
        skips.append(x)
        h, w = x.shape
        x = x.reshape(h // 2, 2, w // 2, 2).mean(axis=(1, 3))
    for skip in reversed(skips):
        x = np.kron(x, block) + 0.125 + 0.25 * skip
    threads = torch.get_num_threads()
    result = phase.predict(KEY, _repin(monkeypatch, payload), raw)
    assert torch.get_num_threads() == threads and list(result) == ["foreground"]
    score = result["foreground"]
    np.testing.assert_array_equal(original, raw, strict=True)
    assert score.dtype == np.float32 and score.flags.c_contiguous
    assert score.flags.owndata and not score.flags.writeable
    np.testing.assert_allclose(score, expit(-2 * x + 0.125), atol=3e-7, rtol=0)


@pytest.mark.parametrize("failure", ["cancel", "callback", "shape", "dtype", "nan", "inf", "load"])
def test_late_rejection_unwinds_and_uses_original_snapshot(monkeypatch, failure):
    torch = pytest.importorskip("torch")
    from loci_engine import instanseg_backend as runtime

    field = (_field() % 2) + 50
    before = field.copy()
    previous = torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()
    finished = False

    def read(*args):
        field.fill(0)
        return {}

    def forward(t, state, x, check):
        nonlocal finished
        assert t.is_inference_mode_enabled() and t.are_deterministic_algorithms_enabled()
        assert t.get_num_threads() == 1 and x.device.type == "cpu" and x.dtype == t.float32
        expected = (before.astype(np.float32) - 50) / np.float32(1.000001)
        np.testing.assert_array_equal(x[0, 0].numpy(), expected, strict=True)
        finished = True
        if failure == "shape":
            return x.transpose(2, 3)
        if failure == "dtype":
            return x.double()
        return x.fill_(float("inf" if failure == "inf" else "nan"))

    def cancel():
        if finished and failure == "callback":
            raise TimeoutError("deadline")
        return finished and failure == "cancel"

    def fail_import():
        raise ValueError("runtime")

    monkeypatch.setattr(phase, "_weights", read)
    monkeypatch.setattr(phase, "_forward", forward)
    if failure == "load":
        monkeypatch.setattr(runtime, "_import_and_verify_runtime", fail_import)
    error = {"cancel": InterruptedError, "callback": TimeoutError}.get(failure, ValueError)
    with pytest.raises(error):
        phase.predict(KEY, b"", field, cancel_check=cancel)
    assert not runtime._EXECUTION_LOCK.locked()
    assert (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()) == previous


def test_gallery_is_a_credited_movie_frame_with_a_distinct_score_overlay():
    directory = (
        Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples" / KEY
    )
    credit = json.loads((directory / "credit.json").read_text(encoding="utf-8"))
    assert credit["modelId"] == KEY and credit["modelVersion"] == phase.MODEL.version
    assert credit["modelWeightsSha256"] == phase.MODEL.sha256
    assert credit["imageLicense"] == "CC-BY-4.0"
    assert credit["sourceUrl"] == "https://doi.org/10.1371/journal.pone.0027315.s014"
    assert credit["sourceFrameIndex"] == 210 and credit["cropYXHW"] == [0, 0, 576, 720]
    assert credit["predictionSettings"]["threshold"] is None
    assert credit["scoreArraySha256"] == {
        "foreground": "4ee1e319fe6b24b541b5f2bfe10a492aee40d9dc3685580fead8b917a4a20848"
    }
    for name, size in (
        ("original", (720, 576)),
        ("overlay", (720, 576)),
        ("thumbnail", (360, 288)),
    ):
        path = directory / f"{name}.webp"
        file = credit["files"][path.name]
        assert hashlib.sha256(path.read_bytes()).hexdigest() == file["sha256"]
        with Image.open(path) as view:
            assert view.size == size == tuple(file["dimensionsXY"]) and view.mode == "RGB"
            r, g, b = view.split()
            if name == "original":
                assert r.tobytes() == g.tobytes() == b.tobytes()
                assert hashlib.sha256(r.tobytes()).hexdigest() == credit["sourcePixelArraySha256"]
                assert credit["sourcePixelArraySha256"] == (
                    "9f811d60625777b936e001ced29008fce9c8856269e4b447895f94e95ede0729"
                )
            else:
                assert r.tobytes() != b.tobytes()
