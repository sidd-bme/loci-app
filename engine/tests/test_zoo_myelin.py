"""Offline checks for the exact rat BF profile, without shipping any checkpoint."""

import hashlib
import json
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from scipy.ndimage import map_coordinates
from scipy.special import expit

from loci_engine import zoo_myelin as bf

KEY = "axon-bf-rat"
ROOT = Path(__file__).resolve().parents[2]


def _raw():
    y, x = np.ogrid[:512, :512]
    return ((y * 7 + x**2 + 3 * x) % 251).astype(np.uint8)


def _pin(monkeypatch, data):
    item = replace(bf.MODEL, bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
    monkeypatch.setattr(bf, "MODEL", item)
    return bytes(data)


def _profile_for_test():
    from loci_engine.zoo_specialists import _profile

    m = bf.MODEL
    return _profile(
        m,
        "myelin",
        m.outputs,
        fixed_shape=m.shape,
        spacing_um=m.reference_spacing_um,
        dtypes=m.dtypes,
    )


def test_immutable_profile_and_no_runtime_or_graph_import():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_myelin import MODEL\n"
            "assert not {'torch','torchvision','onnx','onnxruntime'} & sys.modules.keys()",
        ],
        check=True,
    )
    m = bf.MODEL
    with pytest.raises(FrozenInstanceError):
        m.sha256 = "other"
    profile = _profile_for_test()
    assert profile.id == KEY and profile.kind == "specialist-maps-2d"
    assert profile.fixed_shape == (512, 512) and profile.dtypes == ("uint8",)
    assert profile.spacing_um == (0.1, 0.1) and profile.outputs == ("axon", "myelin")
    assert profile.terms == "MIT" and profile.artifact_id == "model_seg_rat_axon-myelin_bf"
    assert profile.version == "71e238da22ba"
    base = (
        "https://raw.githubusercontent.com/axondeepseg/default-BF-model/"
        "71e238da22bab07a8480827aca7a6cde2c9ad133/model_seg_rat_axon-myelin_bf/"
    )
    assert profile.url == base + "model_seg_rat_axon-myelin_bf.onnx"
    assert profile.reference == base + "model_seg_rat_axon-myelin_bf.json"
    assert profile.checkpoint.filename == m.filename and profile.checkpoint.size == 78_425_560
    assert profile.checkpoint.sha256 == (
        "4bbffb3500575b36b272825ba66f53c591ae71b265f854bf2d106de14984e8a5"
    )


def test_native_crop_preserves_yx_extent_and_xy_origin():
    from loci_engine import specialist_workbench as workbench

    profile = _profile_for_test()
    level = {
        "index": 0,
        "dimensions": dict(t=1, c=1, z=1, y=4228, x=3644, s=1),
        "calibration": dict(axes="YX", unit="nm", spacing=[100, 100]),
    }
    meta = {
        "levels": [level],
        "axes": "YX",
        "sample_semantics": "none",
        "channel_dtypes": ["uint8"],
        "selected_series": 0,
    }
    source = {"source_kind": "native", "metadata": meta}
    region = dict(level=0, x=1566, y=1858, z=0, c=0, t=0, width=512, height=512)
    geometry, dtype = workbench._grid(source, 0, region, profile)
    assert dtype == "uint8" and geometry.axes == "YX" and geometry.unit == "nm"
    assert geometry.spacing == (100.0, 100.0)
    np.testing.assert_array_equal(geometry.world(np.zeros((1, 2)))[0, :2], [156600.0, 185800.0])
    assert workbench._fields(profile) == {"axon": "image", "myelin": "myelin"}
    for change in ({"level": 1}, {"width": 513}, {"height": 511}, {"x": 3133}):
        with pytest.raises(ValueError):
            workbench._grid(source, 0, {**region, **change}, profile)
    for change in ({"sample_semantics": "rgb", "axes": "YXS"}, {"channel_dtypes": ["uint16"]}):
        with pytest.raises(ValueError):
            workbench._grid({**source, "metadata": {**meta, **change}}, 0, region, profile)


def test_audited_layout_and_bounds():
    assert hashlib.sha256(repr(bf._LAYERS).encode()).hexdigest() == (
        "d22e583e1d4c044615187a9a1d33d78f385c15938f6af1614b87feee508dfbf5"
    )
    spans = []
    for ins, outs, weight, *vectors in bf._LAYERS:
        spans.append((weight, weight + 4 * 9 * ins * outs))
        spans.extend((k, k + 4 * outs) for k in vectors)
    assert len(spans) == 110 and sum(end - start for start, end in spans) == 19_601_411 * 4
    prior = 0
    for start, end in sorted(spans):
        assert prior <= start < end <= bf.MODEL.bytes
        prior = end


def test_wrong_input_or_checkpoint_fails_before_read(monkeypatch):
    field = _raw()
    data = _pin(monkeypatch, b"fixed")
    monkeypatch.setattr(np, "frombuffer", lambda *_a, **_k: pytest.fail("premature weight read"))
    for model in (None, KEY.upper(), np.str_(KEY)):
        with pytest.raises(ValueError, match="Select"):
            bf.predict(model, data, field)
    for blob in (None, bytearray(data), memoryview(data), data[1:], data + b"!", b"other"):
        with pytest.raises(ValueError, match="SHA-256"):
            bf.predict(KEY, blob, field)
    for bad in (
        None,
        field[:-1],
        field[:, :-1],
        field[None],
        field[..., None],
        field.astype(np.uint16),
        field.astype(np.float32),
        np.ma.array(field),
    ):
        with pytest.raises(ValueError, match="uint8"):
            bf.predict(KEY, data, bad)
    with pytest.raises(ValueError, match="nonconstant"):
        bf.predict(KEY, data, np.full_like(field, 41))


def _analytical_weights(monkeypatch):
    """Exercise all 19 layers with one intermediate feature instead of 64–512."""
    payload = bytearray()
    rows = []

    def store(values):
        offset = len(payload)
        payload.extend(np.asarray(values, dtype="<f4").tobytes())
        return offset

    for i in range(19):
        ins = 2 if i in (10, 12, 14, 16) else 1
        if i == 18:
            kernel = np.zeros((3, 1, 3, 3))
            kernel[:, 0, 1, 1] = 0, -0.75, 1.5
            rows.append((1, 3, store(kernel), store([11, 0.25, 0.5])))
            continue
        kernel = np.zeros((1, ins, 3, 3))
        if i == 0:
            kernel[0, 0, 2, 0] = 1
            vectors = (-0.25, 1.5, 0.5, 0.125, 1)
        else:
            kernel[0, :, 1, 1] = [0.25, 0.75] if ins == 2 else 1
            vectors = (0, 1, 0, 0, 1 - 1e-5)
        rows.append((ins, 1, store(kernel), *(store(v) for v in vectors)))
    monkeypatch.setattr(bf, "_LAYERS", tuple(rows))
    return _pin(monkeypatch, payload)


def test_asymmetric_signal_pooling_alignment_relu_before_bn_and_two_sigmoids(monkeypatch):
    torch = pytest.importorskip("torch")
    for module, name in ((torch, "load"), (torch.jit, "load")):
        monkeypatch.setattr(module, name, lambda *_a, **_k: pytest.fail("deserialization"))
    payload = _analytical_weights(monkeypatch)
    raw = _raw()[:, ::-1]
    raw.flags.writeable = False
    before = raw.copy()
    field = before.astype(np.float32)
    normalized = (field - field.mean()) / field.std(ddof=0)
    np.testing.assert_array_equal(bf._normalize(raw), normalized, strict=True)
    x = np.zeros(raw.shape)
    x[:-1, 1:] = normalized[1:, :-1]
    x = (np.maximum(x - 0.25, 0) - 0.125) * 1.5 / np.sqrt(1 + 1e-5) + 0.5
    skips = []
    for _ in range(4):
        skips.append(x)
        h, w = x.shape
        x = x.reshape(h // 2, 2, w // 2, 2).max(axis=(1, 3))
    for skip in reversed(skips):
        # align_corners computes the scale and sample positions in the
        # input dtype. SciPy zoom would evaluate both in double precision.
        ratio = (np.array(x.shape, np.float32) - 1) / (np.array(skip.shape, np.float32) - 1)
        grid = np.indices(skip.shape, dtype=np.float32) * ratio[:, None, None]
        x = 0.25 * map_coordinates(x, grid, order=1, mode="nearest") + 0.75 * skip
    scores = bf.predict(KEY, payload, raw)
    assert list(scores) == ["axon", "myelin"]
    np.testing.assert_array_equal(raw, before, strict=True)
    for name, logits in (("axon", 0.25 - 0.75 * x), ("myelin", 0.5 + 1.5 * x)):
        score = scores[name]
        assert score.dtype == np.float32 and score.shape == raw.shape
        assert score.flags.c_contiguous and score.flags.owndata and not score.flags.writeable
        np.testing.assert_allclose(score, expit(logits), atol=1e-6, rtol=0)
    assert np.any(scores["axon"] + scores["myelin"] > 1)


def test_strip_halos_and_skip_channel_order_match_whole_convolution():
    torch = pytest.importorskip("torch")
    # Seven channels force a split inside the plane. Integer-valued inputs
    # make this an exact comparison, including both sides of the seam.
    x = torch.from_numpy(_raw().astype(np.float32))[None, None]
    joined = torch.cat([x + k for k in range(7)], dim=1)
    w = (torch.arange(126, dtype=torch.float32) % 11 - 5).reshape(2, 7, 3, 3)
    b = torch.tensor([-4.0, 2.0])
    checks = []
    actual = bf._conv(torch, joined[:, :3], joined[:, 3:], w, b, lambda: checks.append(True))
    assert len(checks) > 1
    expected = torch.nn.functional.conv2d(joined, w, b, padding=1)
    torch.testing.assert_close(actual, expected, rtol=0, atol=0)


def test_busy_worker_and_early_or_mid_layer_cancellation(monkeypatch):
    from loci_engine import instanseg_backend as runtime

    with pytest.raises(InterruptedError):
        bf.predict(None, b"", None, cancel_check=lambda: True)
    payload = _analytical_weights(monkeypatch)
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        bf.predict(KEY, payload, _raw())
    pytest.importorskip("torch")
    calls = iter([False, False, False, True])
    with pytest.raises(InterruptedError):
        bf.predict(KEY, payload, _raw(), cancel_check=lambda: next(calls))
    assert not runtime._EXECUTION_LOCK.locked()


@pytest.mark.parametrize("parameter,value", [(2, np.nan), (3, np.inf), (7, -1)])
def test_bad_numeric_parameters_abort(monkeypatch, parameter, value):
    pytest.importorskip("torch")
    data = bytearray(_analytical_weights(monkeypatch))
    np.frombuffer(data, "<f4", 1, bf._LAYERS[0][parameter])[0] = value
    with pytest.raises(ValueError, match="Non-finite|variance"):
        bf.predict(KEY, _pin(monkeypatch, data), _raw())


@pytest.mark.parametrize("failure", ["runtime", "shape", "dtype", "nan", "inf", "cancel", "error"])
def test_failure_restores_execution_state(monkeypatch, failure):
    torch = pytest.importorskip("torch")
    from loci_engine import instanseg_backend as runtime

    data = _analytical_weights(monkeypatch)
    previous = torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()
    done = False

    def forward(t, _blob, x, _check):
        nonlocal done
        assert t.is_inference_mode_enabled() and t.are_deterministic_algorithms_enabled()
        assert t.get_num_threads() == 1 and x.device.type == "cpu" and x.dtype == t.float32
        done = True
        if failure == "shape":
            return x
        result = x.repeat(1, 3, 1, 1)
        if failure == "dtype":
            return result.double()
        if failure in ("nan", "inf"):
            result[0, 0, 0, 0] = float(failure)
        return result

    def callback():
        if done and failure == "error":
            raise TimeoutError("deadline")
        return done and failure == "cancel"

    def fail_import():
        raise ValueError("runtime")

    if failure == "runtime":
        monkeypatch.setattr(runtime, "_import_and_verify_runtime", fail_import)
    monkeypatch.setattr(bf, "_forward", forward)
    error = {"error": TimeoutError, "cancel": InterruptedError}.get(failure, ValueError)
    with pytest.raises(error):
        bf.predict(KEY, data, _raw(), cancel_check=callback)
    assert not runtime._EXECUTION_LOCK.locked()
    assert (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()) == previous


def test_example_credits_training_source_and_preserves_the_real_crop(monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts/qa"))
    import zoo_myelin_verify as qa

    folder = ROOT / "desktop/src/renderer/model-zoo/examples" / KEY
    c = json.loads((folder / "credit.json").read_text(encoding="utf-8"))
    assert c["kind"] == "prediction" and c["modelId"] == KEY
    assert c["modelRevision"] == bf.REVISION and c["modelVersion"] == bf.MODEL.version
    assert c["modelLicense"] == "MIT" and c["modelWeightsSha256"] == bf.MODEL.sha256
    assert c["modelWeightsUrl"] == bf.MODEL.url and c["modelConfigUrl"] == bf.MODEL.rdf_url
    assert c["modelConfigSha256"] == qa.PINS[qa.CONFIG][1]
    assert c["imageLicense"] == "CC-BY-4.0" and c["licenseRecord"] == qa.RELEASE
    assert c["sourceUrl"] == "https://doi.org/10.48324/dandi.001440/0.250509.1913"
    assert "training" in c["predictionOrigin"]
    assert c["sourceFiles"] == {k: qa.PINS[k][1] for k in (qa.PNG, qa.SIDECAR, "samples.tsv")}
    assert c["sourceSpacingYXum"] == [0.1, 0.1] and c["sourceShapeYX"] == [4228, 3644]
    assert c["cropYXHW"] == [1858, 1566, 512, 512]
    assert c["predictionSettings"]["processing"] == bf.MODEL.processing
    assert c["predictionSettings"]["threshold"] is None
    assert c["scoreArraySha256"] == {
        "axon": "3703e538aacf417c60eb2e99215a73e218bd825f25d57ad114bf74ee81c85761",
        "myelin": "fe01a98a0032553806a06295397cf88e6e9b53214fcd13afd3d9c3e4315915f3",
    }
    pictures = {}
    for name in ("original.webp", "overlay.webp", "thumbnail.webp"):
        path = folder / name
        assert qa.digest(path.read_bytes()) == c["files"][name]["sha256"]
        with Image.open(path) as im:
            assert list(im.size) == c["files"][name]["dimensionsXY"]
            pictures[name] = np.asarray(im.convert("RGB"))
    original = pictures["original.webp"]
    assert np.array_equal(original, np.repeat(original[..., :1], 3, axis=2))
    assert (
        qa.digest(original[..., 0].copy())
        == c["sourcePixelArraySha256"]
        == ("cfe7f7e709f9b6ca12f99fc28cb837208e2bc6c9fbf9f23619cac6fc91c76695")
    )
    overlay = pictures["overlay.webp"]
    assert overlay.shape == original.shape == (512, 512, 3) and not np.array_equal(
        overlay, original
    )
    thumb = overlay.reshape(256, 2, 256, 2, 3).mean(axis=(1, 3))
    np.testing.assert_array_equal(pictures["thumbnail.webp"], np.rint(thumb).astype(np.uint8))
