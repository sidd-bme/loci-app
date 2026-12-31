"""No publisher files, network, graph interpreter or model archives are used here."""

import hashlib
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest
from scipy.special import expit

from loci_engine import zoo_mgx as mgx

PLANE = "mgx-boundaries-2d"
FINE = "mgx-boundaries-fine-3d"
STANDARD = "mgx-boundaries-3d"
LIGHT = "mgx-boundaries-light-3d"

# Publisher file size and digest followed by the offline tensor-range audit digest.
PINS = {
    PLANE: (
        "cheerful-elephant",
        "Boundaries2d.onnx",
        207_630_119,
        "f761d9d739ca4b41fc8f2f1ebc8f88f056323d7acea338ea16296dc148954f84",
        "5fc7a2fb4ab81abb79f0325368bbbebfdb3f3a65b053f2220d19d0f6a9863ad5",
    ),
    FINE: (
        "stupendous-trex",
        "BoundariesFine.onnx",
        287_420_943,
        "837c643c258940cdccdf9a571a6027f874deb8ee3db5bf3f5507b5797df2790c",
        "f6927c3070df438a3e88c69916263c22c1ed43ee716d5f54247a7f15f1275eb0",
    ),
    STANDARD: (
        "passionate-peacock",
        "Boundaries.onnx",
        287_421_172,
        "b2916afc686fdbb2e2613659a5f962227bf48fb604a8cf394ebe4b5fbf9a4951",
        "950a301c3f1f0799fef8c4af0106fbe8b23f6bc6e65803021c5f5852b9e2f99e",
    ),
    LIGHT: (
        "fast-skunk",
        "BoundariesLight.onnx",
        18_329_766,
        "a38a231a5ccfcf8210705625f14c7e98a13d2804d804c4a6134014d004960b74",
        "8a596fcf1931fd1e0a09abc6ea79d20218b04cff5b34fc98413d628c8fc7b6ab",
    ),
}


def _raw(model):
    return np.arange(np.prod(model.shape), dtype=np.uint16).reshape(model.shape)


def _repin(monkeypatch, model, payload):
    """Isolate small analytical weights without changing any product trust path."""
    item = replace(model, bytes=len(payload), sha256=hashlib.sha256(payload).hexdigest())
    monkeypatch.setattr(mgx, "MODELS", {item.profile_id: item})


def test_closed_profiles_import_without_runtime_or_onnx():
    from loci_engine.zoo_specialists import _profile

    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_mgx import MODELS\n"
            "assert not {'torch','torchvision','onnx','onnxruntime','yaml'} & sys.modules.keys()",
        ],
        check=True,
    )
    assert mgx.MODELS.keys() == PINS.keys()
    with pytest.raises(TypeError):
        mgx.MODELS[PLANE] = None
    for key, m in mgx.MODELS.items():
        alias, filename, size, pin, layout_digest = PINS[key]
        with pytest.raises(FrozenInstanceError):
            m.sha256 = ""
        profile = _profile(
            m,
            "mgx",
            m.outputs,
            fixed_shape=m.shape,
            spacing_um=m.reference_spacing_um,
            dtypes=m.dtypes,
        )
        assert profile.id == key and profile.artifact_id == alias
        assert profile.version == "v0" and profile.terms == "CC-BY-4.0"
        base = f"https://hypha.aicell.io/bioimage-io/artifacts/{alias}/files"
        assert profile.url == f"{base}/{filename}?version=v0"
        assert profile.reference == f"{base}/bioimageio.yaml?version=v0"
        assert profile.checkpoint.filename == filename and profile.checkpoint.size == size
        assert profile.checkpoint.sha256 == pin
        assert profile.outputs == ("boundary",) and profile.dtypes == ("uint8", "uint16", "float32")
        assert profile.kind == ("specialist-maps-2d" if key == PLANE else "specialist-maps-3d")
        assert profile.fixed_shape == ((256, 256) if key == PLANE else (64, 64, 64))
        if key == PLANE:
            assert profile.spacing_um == ()
        else:
            pitch = (0.5113061600261264, 0.4677953350613689, 0.46779533401567336)
            assert profile.spacing_um == tuple(v / (2 if key == FINE else 1) for v in pitch)
        assert len(m.layout) == (50 if key == LIGHT else 69)
        assert hashlib.sha256(repr(m.layout).encode()).hexdigest() == layout_digest
        assert all(0 < start < size - 4 for row in m.layout for start in row)
        assert ("original model licence" in profile.processing) == (key == LIGHT)


@pytest.mark.parametrize("key", [PLANE, STANDARD])
def test_no_padding_channel_inference_or_intensity_repair(key):
    model = mgx.MODELS[key]
    raw = _raw(model)
    for bad in (
        None,
        raw[:-1],
        raw[..., 1:],
        raw[None],
        raw[..., None],
        np.ma.array(raw),
        np.stack([raw] * 3, axis=-1),
        raw.astype(bool),
        raw.astype(np.int16),
        raw.astype(np.float64),
        raw.reshape(-1),
        raw[:1].tolist(),
    ):
        with pytest.raises(ValueError, match="YX block"):
            mgx._field(model, bad)
    for value in (np.nan, np.inf, -np.inf, 1.0):
        data = np.ones_like(raw, dtype=np.float32)
        data.flat[-1] = value
        with pytest.raises(ValueError, match="finite samples and nonconstant"):
            mgx._field(model, data)


@pytest.mark.parametrize("key", [PLANE, LIGHT])
def test_native_spatial_standardization_precision_epsilon_and_light_sample_floor(key):
    m = mgx.MODELS[key]
    raw = _raw(m)
    for a in (
        raw.astype(">u2"),
        raw.astype(np.uint8),
        raw.astype(np.float32) * 1e-13,
        np.where(raw % 2, -1, 1).astype(np.float32) * np.finfo(np.float32).max,
    ):
        a = a[..., ::-1]
        before = a.copy()
        a.flags.writeable = False
        f = a.astype(np.float64)
        expected = ((f - f.mean()) / (np.sqrt(np.mean((f - f.mean()) ** 2)) + 1e-6)).astype("f")
        if key == LIGHT:
            centered = expected.astype(float) - expected.mean(dtype=float)
            sd = np.sqrt(np.square(centered).sum() / (centered.size - 1))
            expected = centered / max(sd, 0.1)
        result = mgx._field(m, a)
        assert result.dtype == np.float32 and result.flags.c_contiguous
        assert not np.shares_memory(a, result)
        np.testing.assert_array_equal(a, before, strict=True)
        np.testing.assert_allclose(result, expected, atol=1e-7, rtol=1e-7)


def test_unknown_or_corrupt_model_cannot_reach_field_or_tensor_read(monkeypatch):
    m = mgx.MODELS[PLANE]
    for alias in (None, [], m.artifact_id, PLANE.upper(), "mgx"):
        with pytest.raises(ValueError, match="supported"):
            mgx.predict(alias, b"", None)
    _repin(monkeypatch, m, b"test")
    monkeypatch.setattr(mgx, "_field", lambda *_: pytest.fail("premature field read"))
    for bad in (None, b"tes", b"testx", b"tast", bytearray(b"test"), memoryview(b"test")):
        with pytest.raises(ValueError, match="SHA-256"):
            mgx.predict(PLANE, bad, None)
    with pytest.raises(InterruptedError):
        mgx.predict(None, None, None, cancel_check=lambda: True)
    sequence = iter([False, True])
    with pytest.raises(InterruptedError):
        mgx.predict(PLANE, b"test", None, cancel_check=lambda: next(sequence))


def test_busy_worker_refuses_before_loading_torch(monkeypatch):
    from loci_engine import instanseg_backend as runtime

    m = mgx.MODELS[PLANE]
    _repin(monkeypatch, m, b"test")
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        mgx.predict(PLANE, b"test", _raw(m))


@pytest.fixture(scope="module")
def torch():
    result = pytest.importorskip("torch")
    pytest.importorskip("torchvision")
    return result


@pytest.mark.parametrize("spatial", [(10, 12), (10, 12, 8)])
@pytest.mark.parametrize(
    ("side", "dilation", "up"), [(3, 1, False), (3, 4, False), (4, 1, False), (4, 1, True)]
)
def test_forced_one_plane_slabs_preserve_edges_and_transpose(
    monkeypatch, torch, spatial, side, dilation, up
):
    from loci_engine import instanseg_backend as runtime

    monkeypatch.setattr(mgx, "_IM2COL_BYTES", 1)
    rng = np.random.default_rng(98)
    f = torch.nn.functional
    rank = len(spatial)
    channels = (2, 3) if up else (3, 2)
    x = torch.from_numpy(rng.normal(size=(1, 2, *spatial)).astype("f"))
    kernel = torch.from_numpy(rng.normal(size=channels + (side,) * rank).astype("f"))
    bias = torch.tensor([-0.3, 0.2, 0.1])
    calls = []
    with runtime._torch_cpu_execution(torch):
        conv = getattr(f, f"conv{'_transpose' if up else ''}{rank}d")
        expected = conv(
            x, kernel, bias, stride=2 if side == 4 else 1, padding=dilation, dilation=dilation
        )
        result = mgx._conv(f, x, kernel, bias, lambda: calls.append(True), up=up, dilation=dilation)
        assert len(calls) >= 5
        torch.testing.assert_close(result, expected, atol=1e-5, rtol=2e-6)


def _analytic_network(model):
    # All convolution inputs use shared zeros except the first channel's residual
    # path. A negative affine shift exercises LeakyReLU and the channel gate.
    # The final residual projection reads the first *skip* channel. The two heads
    # must add logits before applying a single sigmoid.
    rows = [[0] * len(row) for row in model.layout]
    values = np.zeros(2**21 + 2048, "<f4")
    start = 2**21
    for row, column, extra, value in (
        (0, 0, 0, 1),
        (3, 3, 0, -2),
        (-7, 0, 32 if model.light else 16, 1),
        (-2, 0, 0, 1),
        (-2, 1, 0, -0.1),
        (-1, 0, 0, -0.25),
        (-1, 1, 0, 0.35),
    ):
        rows[row][column] = start * 4
        values[start + extra] = value
        start += 1024 if row == -7 else 32
    return replace(
        model, width=16, shape=(16,) * len(model.shape), layout=tuple(tuple(row) for row in rows)
    ), values.tobytes()


@pytest.mark.parametrize("key", [PLANE, STANDARD, LIGHT])
def test_native_full_path_residual_gates_activation_head_sum_and_cancellation(
    monkeypatch, torch, key
):
    from loci_engine import instanseg_backend as runtime

    model, payload = _analytic_network(mgx.MODELS[key])
    _repin(monkeypatch, model, payload)
    raw = _raw(model)[..., ::-1]
    raw.flags.writeable = False
    before = raw.copy()
    expected = expit(0.75 * 0.55 * (mgx._field(model, raw) - 0.11) + 0.25)
    sequence = iter([False] * 13 + [True])
    with pytest.raises(InterruptedError):
        mgx.predict(key, payload, raw, cancel_check=lambda: next(sequence))
    assert not runtime._EXECUTION_LOCK.locked()
    result = mgx.predict(key, payload, raw)
    assert list(result) == ["boundary"]
    score = result["boundary"]
    assert score.dtype == np.float32 and score.flags.c_contiguous
    assert score.flags.owndata and not score.flags.writeable
    np.testing.assert_allclose(score, expected, atol=2e-7, rtol=0)
    np.testing.assert_array_equal(raw, before, strict=True)


@pytest.mark.parametrize(
    "mode", ["parameter", "shape", "dtype", "nan", "inf", "cancel", "callback"]
)
def test_invalid_parameters_logits_and_late_cancellation_restore_runtime(monkeypatch, torch, mode):
    from loci_engine import instanseg_backend as runtime

    m = replace(mgx.MODELS[PLANE], layout=((0, 0),))
    payload = np.full(m.width, np.nan, dtype="<f4").tobytes()
    _repin(monkeypatch, m, payload)
    before = torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()
    finished = False

    def forward(t, model, data, x, check):
        nonlocal finished
        assert t.get_num_threads() == 1 and t.is_inference_mode_enabled()
        assert t.are_deterministic_algorithms_enabled() and x.device.type == "cpu"
        finished = True
        if mode == "shape":
            return x[:, :, :-1]
        if mode == "dtype":
            return x.double()
        if mode in ("nan", "inf"):
            return x.fill_(float(mode))
        return x

    def cancel():
        if finished and mode == "callback":
            raise RuntimeError("cancel callback")
        return finished and mode == "cancel"

    if mode != "parameter":
        monkeypatch.setattr(mgx, "_forward", forward)
    error = {"cancel": InterruptedError, "callback": RuntimeError}.get(mode, ValueError)
    with pytest.raises(error, match="cancel|parameters|logits"):
        mgx.predict(PLANE, payload, _raw(m), cancel_check=cancel)
    assert not runtime._EXECUTION_LOCK.locked()
    assert before == (torch.get_num_threads(), torch.are_deterministic_algorithms_enabled())
