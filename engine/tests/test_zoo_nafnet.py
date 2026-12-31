"""NAFNet-GAN trust boundaries, field semantics and cancellation without downloads."""

import hashlib
import math
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace
from pathlib import Path

import numpy as np
import pytest

from loci_engine import zoo_nafnet as nafnet
from loci_engine import zoo_nafnet_graph as graph
from loci_engine import zoo_restore

KEY = "nafnet-nuclei"
MODEL = nafnet.MODELS[KEY]


def test_closed_profiles_and_storage_layout():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_nafnet import MODELS\n"
            "assert not {'torch', 'torchvision', 'yaml'} & sys.modules.keys()",
        ],
        check=True,
    )
    assert {k: m.artifact_id for k, m in nafnet.MODELS.items()} == {
        KEY: "diplomatic-orangutan",
        "nafnet-planaria": "determined-cricket",
        "nafnet-poisson-gaussian": "lucky-boar",
        "nafnet-tribolium": "resourceful-sheep",
    }
    assert len({m.sha256 for m in nafnet.MODELS.values()}) == 4
    for key, m in nafnet.MODELS.items():
        assert m.profile_id == key and m.terms == "CC-BY-NC-4.0" and m.version == "v0"
        assert m.url.endswith(f"/{m.artifact_id}/files/weights-torchscript.pt?version=v0")
        assert m.rdf_url.endswith(f"/{m.artifact_id}/files/rdf.yaml?version=v0")
        assert m.name and m.domain and "provisional" in m.processing
    with pytest.raises(FrozenInstanceError):
        MODEL.sha256 = "0" * 64
    with pytest.raises(TypeError):
        nafnet.MODELS[KEY] = MODEL
    layout = dict(graph._layout())
    assert len(layout) == 664
    assert sum(math.prod(shape) for shape in layout.values()) == 7_371_345
    assert sum(key.endswith(".beta") for key in layout) == 36
    assert layout["encoder3.7.conv2.weight"] == (256, 1, 3, 3)
    assert layout["middle.11.sca.1.weight"] == (256, 256, 1, 1)
    assert layout["up0.0.weight"] == (512, 256, 1, 1)
    assert layout["decoder3.1.gamma"] == (1, 16, 1, 1)


@pytest.mark.parametrize(
    ("shape", "dtype"),
    [
        ((0, 32), np.uint8),
        ((16, 15), np.uint8),
        ((32, 33), np.uint16),
        ((511, 512), np.float32),
        ((528, 16), np.uint16),
        ((16, 528), np.uint16),
        ((1, 32, 32), np.float32),
        ((256, 256, 3), np.uint8),
        ((16, 32), np.int16),
        ((16, 32), np.float64),
        ((16, 32), np.complex64),
        ((16, 32), np.bool_),
        ((16, 32), object),
    ],
)
def test_unsupported_grids_fail_before_read(shape, dtype):
    with pytest.raises(ValueError, match="multiples|scalar YX"):
        nafnet.predict(KEY, b"", np.broadcast_to(np.zeros((), dtype), shape))


def test_reject_bad_values_and_non_profiles():
    x = np.zeros((16, 32), np.float32)
    for key in ("diplomatic-orangutan", "nafnet", None, [KEY]):
        with pytest.raises(ValueError, match="profile"):
            nafnet.predict(key, b"", x)
    with pytest.raises(ValueError, match="scalar"):
        nafnet.predict(KEY, b"", np.ma.array(x, mask=True))
    x[0, 0] = np.finfo("f4").max
    for value in (np.inf, -np.inf, np.nan, -np.finfo("f4").max):
        x[-1, -1] = value
        with pytest.raises(ValueError, match="finite"):
            nafnet.predict(KEY, b"", x)
    with pytest.raises(InterruptedError):
        nafnet.predict(KEY, b"", x, cancel_check=lambda: True)


def test_content_verification_precedes_any_storage_read(monkeypatch, tmp_path):
    def forbidden(*args, **kwargs):
        pytest.fail("Unverified checkpoint reached a tensor read")

    x = np.zeros((16, 32), np.uint8)
    path = tmp_path / "test.pt"
    path.write_bytes(b"unexpected")
    link = tmp_path / "link"
    link.symlink_to(path)
    folder = tmp_path / "linked"
    folder.symlink_to(tmp_path, target_is_directory=True)
    monkeypatch.setattr(graph.np, "frombuffer", forbidden)
    for untrusted in (b"", bytes(MODEL.bytes), bytes(MODEL.bytes + 1)):
        with pytest.raises(ValueError, match="SHA-256"):
            nafnet.predict(KEY, untrusted, x)
    for bad in (bytearray(4), memoryview(b"1234"), str(path)):
        with pytest.raises(ValueError, match="immutable"):
            nafnet.predict(KEY, bad, x)
    for bad in (path, link, folder / path.name, tmp_path / ".." / path.name, Path("file.pt")):
        with pytest.raises(ValueError, match="regular|link|traversal|absolute"):
            nafnet.predict(KEY, bad, x)
    with pytest.raises(ValueError, match="regular local") as error:
        nafnet.predict(KEY, tmp_path / "missing.pt", x)
    assert str(tmp_path) not in str(error.value)


def test_verified_layout_rejects_nonfinite_storage():
    fixture = bytes(64) + np.float32(np.inf).tobytes() + bytes(MODEL.bytes - 68)
    pin = replace(MODEL, sha256=hashlib.sha256(fixture).hexdigest())
    with pytest.raises(ValueError, match="tensor values"):
        graph.read_state(pin, fixture)


def test_publisher_wrapper_with_known_residual_and_cancellation(monkeypatch):
    torch = pytest.importorskip("torch")
    arrays = {name: np.zeros(shape, np.float32) for name, shape in graph._layout()}
    monkeypatch.setattr(graph, "read_state", lambda *args: arrays)
    old = torch.get_num_threads()
    source = np.arange(16 * 48, dtype=np.uint16).reshape(16, 48)[::-1, ::-1]
    source.setflags(write=False)
    before = source.copy()
    small = (source / source.max() * 2e-7).astype("f4")
    for x in (source, small, np.full((48, 16), 201, np.uint8)):
        field = x.astype("f4")
        span = np.ptp(field)
        normalized = (field - field.min()) / np.maximum(span, np.float32(1e-6))
        for bias in (-0.125, 0.125):
            arrays["ending.bias"].fill(bias)
            result = nafnet.predict(KEY, b"", x)
            expected = np.clip(normalized + bias, 0, 1) * span + field.min()
            np.testing.assert_array_equal(result, expected, strict=True)
            assert result.flags.c_contiguous and result.flags.owndata
    np.testing.assert_array_equal(source, before, strict=True)

    cancellation = iter([False] * 12 + [True])
    with pytest.raises(InterruptedError):
        nafnet.predict(KEY, b"", source, cancel_check=lambda: next(cancellation))
    arrays["ending.bias"].fill(np.inf)
    with pytest.raises(ValueError, match="before clipping"):
        nafnet.predict(KEY, b"", source)
    assert torch.get_num_threads() == old and not zoo_restore._LOCK.locked()


@pytest.mark.parametrize("defect", ["dtype", "shape", "nan", "cancel", "runtime"])
def test_reject_bad_predictions_restore_worker(monkeypatch, defect):
    torch = pytest.importorskip("torch")
    called = []

    def forward(runtime, state, field, check):
        assert runtime.get_num_threads() == 1 and not runtime.is_grad_enabled()
        assert field.shape == (1, 1, 16, 32) and field.device.type == "cpu"
        assert field.dtype == torch.float32 and not runtime.is_autocast_enabled("cpu")
        called.append(True)
        if defect == "dtype":
            return field.double()
        if defect == "shape":
            return field.transpose(-2, -1)
        if defect == "nan":
            return torch.full_like(field, torch.nan)
        return field

    monkeypatch.setattr(graph, "read_state", lambda *args: {})
    monkeypatch.setattr(graph, "forward", forward)
    if defect == "runtime":
        monkeypatch.setattr(zoo_restore, "TORCH_GIT", "different")
    old = torch.get_num_threads()
    expected = InterruptedError if defect == "cancel" else ValueError
    with pytest.raises(expected, match="prediction|runtime|cancelled"):
        nafnet.predict(
            KEY,
            b"",
            np.zeros((16, 32), np.float32),
            cancel_check=lambda: defect == "cancel" and bool(called),
        )
    assert torch.get_num_threads() == old and not zoo_restore._LOCK.locked()
    assert bool(called) == (defect != "runtime")


def test_reject_concurrent_restorations():
    with zoo_restore._LOCK, pytest.raises(ValueError, match="already running"):
        nafnet.predict(KEY, b"", np.zeros((16, 32), np.uint16))
