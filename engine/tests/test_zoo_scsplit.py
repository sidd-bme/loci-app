"""Closed scSplit contracts and runtime behavior, without any downloaded fixture."""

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

from loci_engine import zoo_scsplit as sc
from loci_engine import zoo_scsplit_network as net
from loci_engine.zoo_specialists import _profile

PINS = {
    "scsplit-htlif24": (
        "amiable-otter",
        "joint_indi_plus_HTLIF24.pth",
        29_470_213,
        "077e584cbdc7055a8c40f7817cd8bbb0bf66f4a4cd3d153010c2c1c2e2f73adf",
        ("microtubules", "centromeres"),
    ),
    "scsplit-htt24": (
        "faithful-swan",
        "joint_indi_plus_HTT24.pth",
        29_469_061,
        "712c41d4a0cebb2646a6853320bd3a1ad5eb82807c1a549a3a1bcb39db8f07ea",
        ("golgi", "sox2"),
    ),
}
REPO = Path(__file__).resolve().parents[2]


def test_closed_profiles_keep_runtime_lazy():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_scsplit import MODELS\n"
            "assert not {'torch','torchvision','onnxruntime','yaml'} & sys.modules.keys()",
        ],
        check=True,
    )
    assert sc.MODELS.keys() == PINS.keys()
    with pytest.raises(TypeError):
        sc.MODELS["other"] = None
    for key, m in sc.MODELS.items():
        alias, file, size, sha, outputs = PINS[key]
        with pytest.raises(FrozenInstanceError):
            m.start = 0
        p = _profile(
            m,
            "scsplit",
            m.outputs,
            fixed_shape=m.shape,
            spacing_um=m.reference_spacing_um,
            dtypes=m.dtypes,
        )
        assert p.id == key and p.outputs == outputs and p.artifact_id == alias
        assert p.version == "v0" and p.terms == "BSD-3-Clause"
        assert p.fixed_shape == (512, 512) and p.spacing_um == ()
        assert p.dtypes == ("uint16", "float32")
        assert p.checkpoint.filename == file and p.checkpoint.size == size
        assert p.checkpoint.sha256 == sha
        base = f"https://hypha.aicell.io/bioimage-io/artifacts/{alias}/files"
        assert p.url == f"{base}/{file}?version=v0"
        assert p.reference == f"{base}/rdf.yaml?version=v0"
        layout = net._layout(m.start)
        assert len(layout) == 542
        assert (
            sum(
                math.prod(s) + (0 if s == (384, 128, 1, 1) else s[0])
                for _, s in layout
                if len(s) >= 2
            )
            == 7_281_557
        )
        end = 0
        for offset, shape in sorted(layout):
            assert end < offset and offset % 64 == 0
            end = offset + 4 * math.prod(shape)
        assert end < size


@pytest.mark.parametrize("m", sc.MODELS.values(), ids=sc.MODELS)
def test_native_raw_scale_and_axes(m):
    source = np.arange(512**2, dtype=np.uint16).reshape(m.shape)
    for raw in (source, source[::-1].astype("f"), source[:, ::-1]):
        raw.flags.writeable = False
        before = raw.copy()
        out = sc._field(m, raw)
        np.testing.assert_array_equal(raw, before)
        expected = (raw.astype("f") - np.float32(m.input_mean)) / np.float32(m.input_sd)
        np.testing.assert_array_equal(out, expected, strict=True)
        assert out.flags.c_contiguous and not np.shares_memory(raw, out)
    for invalid in (
        source[:511],
        source[:, :-1],
        source[None],
        source[..., None],
        np.dstack((source,) * 3),
        np.ma.array(source),
        None,
        source.astype("u1"),
        source.astype("i2"),
        source.astype("d"),
        source.astype(bool),
    ):
        with pytest.raises(ValueError, match="512"):
            sc._field(m, invalid)
    for value in (np.nan, np.inf, -np.inf, -1, 65536, 500):
        broken = np.full(m.shape, 500, dtype="f")
        broken[0, 0] = value
        with pytest.raises(ValueError, match="finite raw"):
            sc._field(m, broken)
    for high in (1.0, 255.0):
        with pytest.raises(ValueError, match="peak"):
            sc._field(m, source.astype("f") * (high / 65535))


def _repin(monkeypatch):
    m = sc.MODELS["scsplit-htlif24"]
    item = replace(m, bytes=4, sha256=hashlib.sha256(b"test").hexdigest())
    monkeypatch.setattr(sc, "MODELS", {m.profile_id: item})
    return item


def test_checkpoint_gate_and_early_cancellation(monkeypatch):
    m = _repin(monkeypatch)
    monkeypatch.setattr(sc, "_field", lambda *_: pytest.fail("premature field read"))
    for bad in (None, [], m.artifact_id, m.profile_id.upper(), "scsplit-htt24"):
        with pytest.raises(ValueError, match="supported"):
            sc.predict(bad, b"test", None)
    for bad in (b"", b"tast", b"tests", None, bytearray(b"test"), memoryview(b"test")):
        with pytest.raises(ValueError, match="SHA-256"):
            sc.predict(m.profile_id, bad, None)
    for sequence in ((True,), (False, True)):
        with pytest.raises(InterruptedError):
            sc.predict(m.profile_id, b"test", None, cancel_check=iter(sequence).__next__)


def test_busy_lock_and_runtime_failure(monkeypatch):
    from loci_engine import instanseg_backend as runtime

    m = _repin(monkeypatch)
    raw = np.arange(512**2, dtype=np.uint16).reshape(m.shape)

    def wrong_version():
        raise ValueError("mismatched runtime")

    monkeypatch.setattr(runtime, "_import_and_verify_runtime", wrong_version)
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        sc.predict(m.profile_id, b"test", raw)
    with pytest.raises(ValueError, match="mismatched runtime"):
        sc.predict(m.profile_id, b"test", raw)
    assert not runtime._EXECUTION_LOCK.locked()


def test_query_chunks_keep_every_key_and_cancel_at_boundaries():
    torch = pytest.importorskip("torch")
    rng = np.random.default_rng(3)
    qkv = torch.from_numpy(rng.standard_normal((1, 12, 17, 19)).astype("f"))
    x = qkv[:, :4]
    q, k, v = qkv[0].flatten(1).chunk(3)
    expected = torch.softmax((q.T @ k) / 2, dim=1) @ v.T
    calls = []
    actual = net._attention(torch, x, qkv, lambda: calls.append(1))
    torch.testing.assert_close(actual, expected.T.reshape_as(x))
    assert len(calls) == 2


@pytest.mark.parametrize("mode", ["signed", "nan", "wrong_axes", "double", "cancel"])
def test_output_and_runtime_restoration(monkeypatch, mode):
    from loci_engine import instanseg_backend as runtime

    torch = pytest.importorskip("torch")
    m = _repin(monkeypatch)
    raw = np.arange(512**2, dtype=np.uint16).reshape(m.shape)
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: (torch, {}))
    threads = torch.get_num_threads()
    deterministic = torch.are_deterministic_algorithms_enabled()
    finished = False

    def forward(t, model, data, x, check):
        nonlocal finished
        assert t.get_num_threads() == 1 and t.are_deterministic_algorithms_enabled()
        assert t.is_inference_mode_enabled() and x.device.type == "cpu"
        assert model is m and data == b"test"
        finished = True
        if mode == "nan":
            return x, x * np.nan
        if mode == "wrong_axes":
            return x, x[0]
        if mode == "double":
            return x, x.double()
        return x, x * -2

    monkeypatch.setattr(sc, "_forward", forward)
    if mode == "signed":
        result = sc.predict(m.profile_id, b"test", raw)
        a, b = result.values()
        assert tuple(result) == m.outputs and a.min() < 0 < 1 < a.max()
        assert a.flags.owndata and not a.flags.writeable and not np.shares_memory(a, b)
        np.testing.assert_array_equal(b, -2 * a)
    elif mode == "cancel":
        with pytest.raises(InterruptedError):
            sc.predict(m.profile_id, b"test", raw, cancel_check=lambda: finished)
    else:
        with pytest.raises(ValueError, match="estimate"):
            sc.predict(m.profile_id, b"test", raw)
    assert torch.get_num_threads() == threads
    assert torch.are_deterministic_algorithms_enabled() == deterministic
    assert not runtime._EXECUTION_LOCK.locked()


@pytest.mark.parametrize("m", sc.MODELS.values(), ids=sc.MODELS)
def test_credited_outputs_and_original_pixels(m):
    folder = REPO / "desktop/src/renderer/model-zoo/examples" / m.profile_id
    credit = json.loads((folder / "credit.json").read_text(encoding="utf-8"))
    assert credit["modelId"] == m.profile_id and credit["kind"] == "prediction"
    assert credit["modelArtifactId"] == m.artifact_id
    assert credit["modelCheckpointSha256"] == m.sha256
    assert credit["modelLicense"] == m.terms and credit["modelRdfUrl"] == m.rdf_url
    assert credit["licenseUrl"] == "https://creativecommons.org/licenses/by/4.0/"
    assert credit["inputChannel"] == 2 and credit["sourceSpacingZYXum"] is None
    assert tuple(credit["scoreSha256"]) == tuple(credit["referenceChannels"]) == m.outputs
    assert set(credit["files"]) == {"original.webp", "overlay.webp", "thumbnail.webp"}
    for file, detail in credit["files"].items():
        assert hashlib.sha256((folder / file).read_bytes()).hexdigest() == detail["sha256"]
        with Image.open(folder / file) as im:
            im.load()
            assert im.mode == "RGB" and list(im.size) == detail["dimensionsXY"]
            assert im.size == ((256, 256) if file == "thumbnail.webp" else (512, 512))


@pytest.mark.parametrize("draws", [(0.2, 0.4), (0.0, 0.4), (0.2, 1.0), (1.1, 0.2), (0.3, np.nan)])
def test_separate_conditioning_draws_fail_closed_at_invalid_endpoints(monkeypatch, draws):
    torch = pytest.importorskip("torch")
    stream = iter(draws)
    x = torch.ones((1, 1, 4, 4))
    weights = iter([None] * 157 + [torch.zeros((1, 1, 7, 7)), torch.zeros(1)])

    def regressor(*args):
        return torch.full_like(x, next(stream))

    monkeypatch.setattr(net, "_unet", regressor)
    if draws[0] == 0.2 and draws[1] == 0.4:
        assert net._times(torch, x, weights, None, None) == pytest.approx((0.2, 0.6))
    else:
        with pytest.raises(ValueError, match="two-component"):
            net._times(torch, x, weights, None, None)


def test_leakage_diagnostic_separates_shared_content_from_added_signal(monkeypatch):
    monkeypatch.syspath_prepend(str(REPO / "scripts/qa"))
    from zoo_scsplit_fields import metrics

    a = np.array([0, 0, 1, 1], dtype=np.float64)
    b = a + [0, 1, 0, 1]
    result = metrics((a, b, a + b), {"first": 4 + 2 * a + b / 5, "second": b})
    assert result["first"]["otherSlope"] == pytest.approx(b.std() / (5 * a.std()))
    assert result["second"]["rOther"] > 0.7
    assert result["second"]["otherSlope"] == pytest.approx(0)
