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
from scipy.ndimage import zoom
from scipy.special import expit

from loci_engine import zoo_collagen as psr

KEY = "cocomasld-psr-collagen"
SPACING = (0.226, 0.227)


def _rgb():
    y, x, c = np.ogrid[:512, :512, :3]
    return ((x**2 + y * 5 + 71 * c) % 256).astype(np.uint8)


def test_exact_profiles_are_immutable_and_import_without_model_runtimes():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_collagen import MODELS\n"
            "assert not {'torch', 'h5py', 'tensorflow', 'keras'} & sys.modules.keys()",
        ],
        check=True,
    )
    pins = {
        "collagen": "e75e500c96109d57b244616cccc9802d59fc8e5b17a0a2977f74d0d3cb691e4f",
        "tissue": "962c673175e7ee36db8798093c5a3db4bad38d46f00dc052660fe8d0ef7e7986",
    }
    assert set(psr.MODELS) == {KEY, "cocomasld-psr-tissue"}
    for output, digest in pins.items():
        key = f"cocomasld-psr-{output}"
        m = psr.MODELS[key]
        assert m.profile_id == key and m.outputs == (output,)
        assert m.shape == (512, 512) and m.dtypes == ("uint8",)
        assert m.sha256 == digest and m.bytes == 6_366_648
        assert m.terms == "MIT (repository)" and m.version == "342b81daf9eb"
        assert m.artifact_id == f"unet_mini_CoCoMASLD_PSR_{output}"
        assert m.filename == m.artifact_id + ".h5"
        assert m.url == (
            "https://raw.githubusercontent.com/mkatw/decoding-fibrosis/"
            "342b81daf9eb9d2348d1c6ee2f358c9f182ea60e/histology/collagen-segmentation/"
            f"models/{m.filename}"
        )
        with pytest.raises(FrozenInstanceError):
            m.sha256 = ""
    with pytest.raises(TypeError):
        psr.MODELS["unknown"] = psr.MODELS[KEY]
    for unknown in [None, [], "collagen", "cocomasld-psr", psr.MODELS[KEY].filename]:
        with pytest.raises(ValueError, match="Unknown"):
            psr.plan_grid(unknown, (512, 512), spacing_yx_um=SPACING)


def test_native_spacing_preserved_without_inferring_acquisition_or_resizing():
    grid = psr.plan_grid(KEY, [512, 512], spacing_yx_um=SPACING)
    assert grid == {
        "native_shape_yx": [512, 512],
        "spacing_yx_um": list(SPACING),
        "reference_spacing_yx_um": [0.23, 0.23],
        "input_resampling": "none",
    }
    for shape in [None, (), (512.0, 512), (512, 511), (513, 512), (1, 512, 512)]:
        with pytest.raises(ValueError, match="512"):
            psr.plan_grid(KEY, shape, spacing_yx_um=SPACING)
    for spacing in [None, [], (0.23,), (0.23,) * 3, "xy"]:
        with pytest.raises(ValueError, match="spacing"):
            psr.plan_grid(KEY, (512, 512), spacing_yx_um=spacing)
    for bad in [
        True,
        np.bool_(True),
        np.timedelta64(1, "ns"),
        "0.23",
        0,
        -1,
        np.inf,
        np.nan,
        10**512,
        None,
    ]:
        for spacing in [(0.23, bad), (bad, 0.23)]:
            with pytest.raises(ValueError, match="spacing"):
                psr.predict(KEY, b"", _rgb(), spacing_yx_um=spacing)


def test_rgb_sample_identity_and_bounds_checked_before_weights():
    rgb = _rgb()
    for image in (
        None,
        rgb[:, :, 0],
        rgb.transpose(2, 0, 1),
        rgb[:, :-1],
        rgb[None],
        np.zeros((512, 512, 4), np.uint8),
        np.ma.array(rgb, mask=False),
        rgb.astype(np.uint16),
        rgb.astype(np.float32),
    ):
        with pytest.raises(ValueError, match="RGB|512"):
            psr.predict(KEY, b"", image, spacing_yx_um=SPACING)


def test_layout_matches_reviewed_numeric_ranges():
    assert hashlib.sha256(repr(psr._LAYERS).encode()).hexdigest() == (
        "4b8b19019370fccc5b6990cceebc1b5bf51bd52a7fac50e86de39f4631d56c6b"
    )
    spans = []
    for _, k, ins, outs, kernel, bias in psr._LAYERS:
        spans.extend([(kernel, kernel + 4 * k * k * ins * outs), (bias, bias + 4 * outs)])
    assert len(spans) == 26 and sum(b - a for a, b in spans) == 517_729 * 4
    previous = 0
    for start, end in sorted(spans):
        assert previous <= start < end <= psr.MODELS[KEY].bytes
        previous = end


def test_same_registered_gallery_crop_and_distinct_native_scores():
    examples = Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples"
    digests = {
        psr.COLLAGEN: "b6388b301a9654c99c2da6cd4e6e73a1b044f20f5183e757a11c32917e222c65",
        psr.TISSUE: "b58a619c50e94bd20e63b434a6a2f212eb6453628fe9b323980c5f6a19c8c9cc",
    }
    source = "4ae798f5cccd938f60df810e24fb0c6e4c1a3196c7ba96ef3c68e658883f2d41"
    overlays = set()
    for key, model in psr.MODELS.items():
        directory = examples / key
        credit = json.loads((directory / "credit.json").read_text(encoding="utf-8"))
        assert credit["modelId"] == key and credit["modelVersion"] == model.version
        assert credit["modelWeightsSha256"] == model.sha256
        assert credit["imageLicense"] == "CC-BY-4.0"
        assert credit["sourceUrl"] == "https://doi.org/10.5281/zenodo.20929332"
        assert credit["cropYXHW"] == [19456, 6400, 512, 512]
        assert credit["sourceSpacingYXum"] == [0.22093100324768575] * 2
        assert credit["scoreArraySha256"] == {model.outputs[0]: digests[key]}
        assert credit["predictionSettings"]["threshold"] is None
        with Image.open(directory / "original.webp") as image:
            assert image.mode == "RGB" and image.size == (512, 512)
            assert hashlib.sha256(image.tobytes()).hexdigest() == source
            assert credit["sourcePixelArraySha256"] == source
        for name in ("original.webp", "overlay.webp", "thumbnail.webp"):
            path = directory / name
            assert hashlib.sha256(path.read_bytes()).hexdigest() == credit["files"][name]["sha256"]
            with Image.open(path) as view:
                assert list(view.size) == credit["files"][name]["dimensionsXY"]
        overlays.add(credit["files"]["overlay.webp"]["sha256"])
    assert len(overlays) == 2


def _pin(monkeypatch, content, key=KEY):
    profile = replace(psr.MODELS[key], sha256=hashlib.sha256(content).hexdigest())
    monkeypatch.setattr(psr, "MODELS", {**psr.MODELS, key: profile})
    return bytes(content)


def test_wrong_size_digest_profile_and_mutable_inputs_fail_before_numeric_read(monkeypatch):
    data = _pin(monkeypatch, bytes(psr.MODELS[KEY].bytes))
    monkeypatch.setattr(np, "frombuffer", lambda *a, **k: pytest.fail("premature numeric read"))
    for wrong in [None, bytearray(data), memoryview(data), data[1:], data[:-1] + b"!"]:
        with pytest.raises(ValueError, match="SHA-256"):
            psr.predict(KEY, wrong, _rgb(), spacing_yx_um=SPACING)
    with pytest.raises(ValueError, match="SHA-256"):
        psr.predict(psr.TISSUE, data, _rgb(), spacing_yx_um=SPACING)


def test_preflight_cancel_and_worker_lock_are_fail_closed(monkeypatch):
    from loci_engine import instanseg_backend as runtime

    with pytest.raises(InterruptedError):
        psr.predict(None, b"", None, spacing_yx_um=None, cancel_check=lambda: True)
    monkeypatch.setattr(psr, "_weights", lambda *args: {})
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        psr.predict(KEY, b"", _rgb(), spacing_yx_um=SPACING)


@pytest.mark.parametrize("index", [-2, -1])
def test_nonfinite_kernel_or_bias_rejected(monkeypatch, index):
    content = bytearray(psr.MODELS[KEY].bytes)
    offset = psr._LAYERS[-1][index]
    np.frombuffer(content, "<f4", 1, offset)[0] = np.inf
    with pytest.raises(ValueError, match="Non-finite"):
        psr.predict(KEY, _pin(monkeypatch, content), _rgb(), spacing_yx_um=SPACING)


def test_native_tissue_route_rgb_order_skips_pool_interpolation_and_logits(monkeypatch):
    torch = pytest.importorskip("torch")
    content = bytearray(psr.MODELS[psr.TISSUE].bytes)
    # Route a displaced green sample through all scales, with distinct skip coefficients.
    for name, k, ins, outs, kernel, bias in psr._LAYERS:
        shape = (k, k, ins, outs)
        weight = np.frombuffer(content, "<f4", math.prod(shape), kernel).reshape(shape)
        offset = np.frombuffer(content, "<f4", outs, bias)
        if name == "down0_0":
            weight[2, 0, 1, 0] = 1
            offset[0] = -0.25
        elif name == "output":
            weight[0, 0, 0, 0] = -2
            offset[0] = 0.25
        else:
            weight[1, 1, 0, 0] = 1
            if name.endswith("after_concat_0"):
                weight[1, 1, ins // 2, 0] = 0.5
    checkpoint = _pin(monkeypatch, content, psr.TISSUE)
    image = _rgb()[:, ::-1]
    original = image.copy()
    image.flags.writeable = False
    fine = np.zeros((512, 512))
    fine[:-1, 1:] = np.maximum(original[1:, :-1, 1] / 255 - 0.25, 0)
    mid = fine.reshape(256, 2, 256, 2).max(axis=(1, 3))
    coarse = mid.reshape(128, 2, 128, 2).max(axis=(1, 3))
    up = zoom(coarse, 2, order=1, mode="nearest", grid_mode=True) + 0.5 * mid
    up = zoom(up, 2, order=1, mode="nearest", grid_mode=True) + 0.5 * fine
    previous = torch.get_num_threads()
    result = psr.predict(psr.TISSUE, checkpoint, image, spacing_yx_um=SPACING)
    assert list(result) == ["tissue"] and torch.get_num_threads() == previous
    score = result["tissue"]
    np.testing.assert_array_equal(image, original)
    assert score.dtype == np.float32 and score.flags.c_contiguous
    assert score.flags.owndata and not score.flags.writeable
    np.testing.assert_allclose(score, expit(-2 * up + 0.25), atol=3e-7, rtol=0)


@pytest.mark.parametrize("fault", ["cancel", "raise", "shape", "dtype", "inf", "runtime"])
def test_late_failure_unwinds_and_preserves_snapshot(monkeypatch, fault):
    torch = pytest.importorskip("torch")
    from loci_engine import instanseg_backend as runtime

    rgb = _rgb()
    original = rgb.copy()
    previous = torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()
    stop = False

    def load(*args):
        rgb.fill(0)
        return {}

    def forward(t, state, x, check):
        nonlocal stop
        assert t.is_inference_mode_enabled() and t.get_num_threads() == 1
        assert t.are_deterministic_algorithms_enabled()
        assert x.device.type == "cpu" and x.dtype == torch.float32
        np.testing.assert_array_equal(x[0].numpy(), (original.transpose(2, 0, 1) / 255).astype("f"))
        stop = True
        if fault == "raise":
            raise TimeoutError("deadline")
        if fault == "shape":
            return x
        if fault == "dtype":
            return x[:, :1].double()
        return x[:, :1].fill_(float("inf"))

    def fail_import():
        raise ValueError("runtime")

    monkeypatch.setattr(psr, "_weights", load)
    monkeypatch.setattr(psr, "_forward", forward)
    if fault == "runtime":
        monkeypatch.setattr(runtime, "_import_and_verify_runtime", fail_import)
    error = {"cancel": InterruptedError, "raise": TimeoutError}.get(fault, ValueError)
    with pytest.raises(error):
        psr.predict(
            KEY, b"", rgb, spacing_yx_um=SPACING, cancel_check=lambda: stop and fault == "cancel"
        )
    assert not runtime._EXECUTION_LOCK.locked()
    assert (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()) == previous
