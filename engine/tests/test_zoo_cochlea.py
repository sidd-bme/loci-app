"""CochleaNet contracts. Full public case checks live in scripts/qa/verify_cochlea.py."""

import hashlib
import json
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from scipy.special import expit

from loci_engine import instanseg_backend as runtime
from loci_engine import zoo_cochlea as zoo
from loci_engine import zoo_cochlea_network as graph

CELLS = ("foreground", "center_distance", "boundary_distance")
RIBBON = ("synapse_heatmap",)
KEYS = {
    "cochlea-ihc": ("content-fish", (64, 256, 256), 2),
    "cochlea-sgn": ("knowledgeable-mouse", (64, 256, 256), 2),
    "cochlea-ihc-lowres": ("confused-cow", (32, 256, 256), 2),
    "cochlea-sgn-lowres": ("nervous-shark", (32, 128, 128), 1),
    "cochlea-ribbon": ("loyal-ant", (64, 256, 256), 1),
}
DATA = b"contract-test-only"
SHAPE = (5, 7, 11)


def test_profile_lookup_does_not_load_torch():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys; from loci_engine import zoo_cochlea; assert 'torch' not in sys.modules",
        ],
        check=True,
    )
    assert zoo.MODELS.keys() == KEYS.keys()
    assert len({m.sha256 for m in zoo.MODELS.values()}) == 5
    with pytest.raises(TypeError):
        zoo.MODELS["anything"] = None
    with pytest.raises(FrozenInstanceError):
        zoo.MODELS["cochlea-ribbon"].shape = ()
    for wrong in (None, [], "loyal-ant", "cochlea", "Cochlea-ihc"):
        with pytest.raises(ValueError, match="Unknown"):
            zoo.predict(wrong, DATA, None)


@pytest.mark.parametrize("key", KEYS)
def test_native_grid_and_release_are_bound_to_the_gallery(key):
    m = zoo.MODELS[key]
    artifact, shape, stride = KEYS[key]
    ribbon = key == "cochlea-ribbon"
    base = f"https://hypha.aicell.io/bioimage-io/artifacts/{artifact}/files/"
    assert (m.profile_id, m.artifact_id, m.version, m.terms) == (key, artifact, "v0", "MIT")
    assert m.url == base + "weights.pt?version=v0" and m.rdf_url == base + "rdf.yaml?version=v0"
    assert m.bytes == (85_445_401 if ribbon else 85_445_721)
    assert (m.shape, m.first_z_stride, m.dtypes) == (shape, stride, ("uint16", "float32"))
    assert m.reference_spacing_um == ((0.38,) * 3 if shape[0] == 64 else (3, 1.887779, 1.887779))
    assert m.outputs == (RIBBON if ribbon else CELLS)
    assert m.halo == ((16, 64, 64) if ribbon else (shape[0] // 4, 32, 32))
    folder = Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples" / key
    credit = json.loads((folder / "credit.json").read_text(encoding="utf8"))
    assert credit["modelId"] == key and credit["kind"] == "prediction"
    assert credit["modelSource"] == m.url and credit["modelCheckpointSha256"] == m.sha256
    assert credit["sourceUrl"] == f"https://bioimage.io/#/artifacts/{m.artifact_id}/{m.version}"
    assert credit["sourceAssetUrl"] == base + "test_input.npy?version=v0"
    assert credit["sourceShape"] == [1, 1, *shape] and credit["sourceAxes"] == "BCZYX"
    assert (
        credit["imageLicense"] == "MIT"
        and "Permission is hereby granted" in credit["licenseNotice"]
    )
    assert tuple(credit["scoreSha256"]) == m.outputs
    assert tuple(credit["sourceSpacingZYXum"]) == m.reference_spacing_um
    assert credit["processing"] == m.processing
    y, x, h, w = credit["cropYXHW"]
    assert 0 <= credit["zeroBasedZ"] < shape[0]
    assert 0 <= y < y + h <= shape[1] and 0 <= x < x + w <= shape[2]
    files = credit["files"]
    assert set(files) == {"original.webp", "overlay.webp", "thumbnail.webp"}
    assert files["overlay.webp"]["sha256"] != files["original.webp"]["sha256"]
    for name, info in files.items():
        path = folder / name
        assert hashlib.sha256(path.read_bytes()).hexdigest() == info["sha256"]
        with Image.open(path) as image:
            assert image.format == "WEBP"
            assert image.size == tuple(info["dimensionsXY"]) == (w, h)
            image.load()


@pytest.fixture
def pinned(monkeypatch):
    monkeypatch.setattr(
        zoo,
        "MODELS",
        {
            key: replace(m, shape=SHAPE, sha256=hashlib.sha256(DATA).hexdigest(), bytes=len(DATA))
            for key, m in zoo.MODELS.items()
        },
    )


def _raw(dtype="uint16"):
    data = np.arange(np.prod(SHAPE), dtype=dtype).reshape(SHAPE)[::-1, :, ::-1]
    data.setflags(write=False)
    return data


def test_identity_before_numeric_access_and_interrupts(pinned, monkeypatch, tmp_path):
    monkeypatch.setattr(graph, "forward", lambda *_: pytest.fail("unexpected network call"))
    for bad in (bytearray(DATA), memoryview(DATA), DATA[::-1], DATA[1:], tmp_path, None):
        with pytest.raises(ValueError, match="SHA-256") as error:
            zoo.predict("cochlea-ihc", bad, _raw())
        assert str(tmp_path) not in str(error.value)
    with pytest.raises(InterruptedError):
        zoo.predict("cochlea-sgn", b"", None, cancel_check=lambda: True)
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        zoo.predict("cochlea-ihc", DATA, _raw())


def test_refuse_non_scalar_wrong_axes_invalid_dtype_and_statistics(pinned):
    a = _raw()
    for bad in (
        None,
        a[0],
        a[None],
        a.transpose(0, 2, 1),
        a[:-1],
        np.ma.array(a, mask=False),
        np.zeros_like(a),
        a.astype("float64"),
        a.astype("uint8"),
        a.astype(">u2"),
        a.astype("int16"),
    ):
        with pytest.raises(ValueError, match="ZYX|nonconstant"):
            zoo.predict("cochlea-sgn", DATA, bad)
    for value in (np.nan, np.inf, -np.inf, np.finfo("f4").max):
        raw = a.astype("float32")
        raw[0] = value
        with pytest.raises(ValueError, match="finite|statistics"):
            zoo.predict("cochlea-sgn", DATA, raw)
    assert not runtime._EXECUTION_LOCK.locked()


@pytest.mark.parametrize("key", KEYS)
@pytest.mark.parametrize("dtype", ["uint16", "float32"])
def test_channel_order_whole_block_normalization_and_signed_heatmap(
    pinned, monkeypatch, key, dtype
):
    torch = pytest.importorskip("torch")
    raw = _raw(dtype)
    original = raw.copy()
    reference = original.astype("float32")
    reference = (reference - reference.mean()) / (reference.std() + np.float32(1e-6))

    def forward(m, checkpoint, x, check):
        assert checkpoint is DATA and m.profile_id == key
        assert x.shape == (1, 1, *SHAPE) and x.is_contiguous()
        assert torch.get_num_threads() == 1 and torch.is_inference_mode_enabled()
        assert torch.are_deterministic_algorithms_enabled() and not torch.is_autocast_enabled("cpu")
        np.testing.assert_array_equal(x.numpy()[0, 0], reference)
        check()
        return x if m.outputs == RIBBON else torch.cat((x, -x, 2 * x), dim=1)

    monkeypatch.setattr(graph, "forward", forward)
    output = zoo.predict(key, DATA, raw)
    np.testing.assert_array_equal(raw, original, strict=True)
    assert tuple(output) == zoo.MODELS[key].outputs
    for result in output.values():
        assert result.flags.owndata and result.flags.c_contiguous and result.dtype == np.float32
        assert not np.shares_memory(raw, result)
    if key == "cochlea-ribbon":
        np.testing.assert_array_equal(output["synapse_heatmap"], reference)
        assert reference.min() < 0 and reference.max() > 1
    else:
        for field, factor in zip(CELLS, (1, -1, 2), strict=True):
            np.testing.assert_allclose(output[field], expit(factor * reference), atol=1e-7, rtol=0)


@pytest.mark.parametrize("failure", ["cancel", "revoked", "nan", "inf", "shape", "dtype", "wrong"])
def test_reject_invalid_outputs_and_release_worker_state(pinned, monkeypatch, failure):
    torch = pytest.importorskip("torch")
    entered = False

    def forward(m, data, x, check):
        nonlocal entered
        entered = True
        if failure == "wrong":
            return None
        if failure in {"nan", "inf"}:
            return x.fill_(float(failure))
        if failure == "shape":
            return x[:, :, :-1]
        if failure == "dtype":
            return x.double()
        return x

    def cancel():
        if entered and failure == "revoked":
            raise PermissionError
        return entered and failure == "cancel"

    monkeypatch.setattr(graph, "forward", forward)
    before = torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()
    exc = {"cancel": InterruptedError, "revoked": PermissionError}.get(failure, ValueError)
    with pytest.raises(exc):
        zoo.predict("cochlea-ribbon", DATA, _raw(), cancel_check=cancel)
    assert entered and not runtime._EXECUTION_LOCK.locked()
    assert (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()) == before


@pytest.mark.parametrize("z_stride", [1, 2])
@pytest.mark.parametrize("rows", [1, 3, 20])
def test_decoder_global_statistics_and_all_stripe_boundaries(monkeypatch, z_stride, rows):
    torch = pytest.importorskip("torch")
    f = torch.nn.functional
    rng = np.random.default_rng(3095)

    def values(*shape):
        return torch.from_numpy(rng.normal(size=shape).astype("float32"))

    x = values(1, 6, 5, 7, 9)
    sampler = values(3, 6, 1, 1, 1), values(3)
    scale = (z_stride, 2, 2)
    skip = values(1, 3, 5 * z_stride, 14, 18)
    kernel = values(3, 6, 3, 3, 3), values(3)
    monkeypatch.setattr(graph, "_SCRATCH", rows * 27 * 6 * 18 * 4)
    with runtime._torch_cpu_execution(torch):
        up = f.interpolate(x, scale_factor=scale, mode="trilinear", align_corners=False)
        whole = torch.cat([f.conv3d(up, *sampler), skip], dim=1)
        expected = f.conv3d(f.instance_norm(whole), *kernel, padding=1).relu()
        planes = graph._normalized_planes(x, sampler, scale, lambda: None)
        actual = graph._convolve(skip, kernel, lambda: None, planes)
        assert actual is skip
        torch.testing.assert_close(actual, expected, rtol=2e-5, atol=1e-5)
        assert next(planes, None) is None
        pooled = graph._pool(actual, scale, lambda: None)
        torch.testing.assert_close(pooled, f.max_pool3d(actual, scale), rtol=0, atol=0)


def test_expanding_encoder_convolution_and_cancellation_between_stripes(monkeypatch):
    torch = pytest.importorskip("torch")
    f = torch.nn.functional
    x = torch.from_numpy(_raw("float32").copy())[None, None]
    layer = torch.arange(54, dtype=torch.float32).reshape(2, 1, 3, 3, 3) / 100, torch.zeros(2)
    monkeypatch.setattr(graph, "_SCRATCH", 1)
    with runtime._torch_cpu_execution(torch):
        expected = f.conv3d(f.instance_norm(x), *layer, padding=1).relu()
        actual = graph._convolve(x.clone(), layer, lambda: None)
        torch.testing.assert_close(actual, expected, rtol=1e-6, atol=1e-6)
        checks = iter(range(10))

        def stop():
            if next(checks) == 5:
                raise InterruptedError

        with pytest.raises(InterruptedError):
            graph._convolve(x, layer, stop)


def test_mismatched_cpu_runtime_fails_before_graph(pinned, monkeypatch):
    pytest.importorskip("torch")
    monkeypatch.setattr(zoo, "EXPECTED_TORCH_GIT_VERSION", "unexpected")
    monkeypatch.setattr(graph, "forward", lambda *_: pytest.fail("unexpected network call"))
    with pytest.raises(ValueError, match="pinned CPU"):
        zoo.predict("cochlea-ihc", DATA, _raw())
    assert not runtime._EXECUTION_LOCK.locked()


@pytest.mark.parametrize("ribbon", [False, True])
def test_read_only_numeric_spans_and_no_loader(monkeypatch, ribbon):
    torch = pytest.importorskip("torch")
    monkeypatch.setattr(torch, "load", lambda *_: pytest.fail("deserialization"))
    monkeypatch.setattr(torch.jit, "load", lambda *_: pytest.fail("deserialization"))
    # Test only a miniature first layer at the two distinct release offsets.
    # verify_cochlea.py checks all 46 tensors against each real ZIP directory.
    kernel = np.arange(27, dtype="<f4").reshape(1, 1, 3, 3, 3)
    offset = 9536 if ribbon else 9600
    bias = 13056 if ribbon else 13120
    data = bytearray(bias + 4)
    data[offset : offset + kernel.nbytes] = kernel.tobytes()
    data[bias:] = np.float32(-1.5).tobytes()
    actual, intercept = graph._layer(bytes(data), ribbon, 0, 1, 1)
    np.testing.assert_array_equal(actual.numpy(), kernel, strict=True)
    assert intercept.item() == -1.5
    data[bias:] = np.float32(np.nan).tobytes()
    with pytest.raises(ValueError, match="weights"):
        graph._layer(bytes(data), ribbon, 0, 1, 1)
