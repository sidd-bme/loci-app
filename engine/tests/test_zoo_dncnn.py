"""DnCNN trust, scale and native-grid checks without external files or downloads."""

import hashlib
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest

from loci_engine import zoo_dncnn as dn
from loci_engine import zoo_restore

MODEL = dn.MODEL
KEY = "dncnn-gray-blind"


def _plane():
    return np.arange(256**2, dtype=np.uint16).reshape(256, 256)


def test_profile_and_lazy_import():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_dncnn import MODEL\n"
            "assert not {'torch', 'torchvision', 'yaml'} & sys.modules.keys()",
        ],
        check=True,
    )
    assert (MODEL.profile_id, MODEL.artifact_id, MODEL.version) == (KEY, "tough-lion", "v0")
    assert MODEL.terms == "MIT" and MODEL.shape == (256, 256)
    assert MODEL.dtypes == ("uint8", "uint16", "float32")
    assert MODEL.outputs == ("restored",) and "natural images" in MODEL.processing
    assert MODEL.url.endswith("/tough-lion/files/weights.pt?version=v0")
    assert MODEL.rdf_url.endswith("/tough-lion/files/bioimageio.yaml?version=v0")
    with pytest.raises(FrozenInstanceError):
        MODEL.sha256 = "0" * 64


@pytest.mark.parametrize(
    ("shape", "dtype"),
    [
        ((0, 256), np.uint8),
        ((255, 256), np.uint8),
        ((256, 257), np.uint16),
        ((512, 512), np.float32),
        ((1, 256, 256), np.float32),
        ((256, 256, 3), np.uint8),
        ((256, 256), np.float64),
        ((256, 256), np.int16),
        ((256, 256), np.bool_),
        ((256, 256), object),
    ],
)
def test_reject_unsupported_planes_before_weights(shape, dtype):
    with pytest.raises(ValueError, match="scalar"):
        dn.predict(KEY, b"", np.broadcast_to(np.zeros((), dtype), shape))


def test_require_specific_profile_and_finite_resolvable_span():
    field = _plane().astype("f4")
    for key in ("tough-lion", None, [KEY]):
        with pytest.raises(ValueError, match="profile"):
            dn.predict(key, b"", field)
    with pytest.raises(ValueError, match="scalar"):
        dn.predict(KEY, b"", np.ma.array(field, mask=False))
    for x in (np.inf, -np.inf, np.nan):
        field[0, 0] = x
        with pytest.raises(ValueError, match="finite"):
            dn.predict(KEY, b"", field)
    for lo, hi in ((3, 3), (0, 1e-6), (-3e38, 3e38)):
        field.fill(lo)
        field[0, 0] = hi
        with pytest.raises(ValueError, match="span"):
            dn.predict(KEY, b"", field)


def test_digest_precedes_storage_read(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("Read storage before checking the full immutable snapshot")

    field = _plane()
    monkeypatch.setattr(np, "frombuffer", forbidden)
    for bad in (b"", bytes(MODEL.bytes), bytes(MODEL.bytes + 1), bytearray(4), memoryview(b"")):
        with pytest.raises(ValueError, match="SHA-256"):
            dn.predict(KEY, bad, field)
    with pytest.raises(InterruptedError):
        dn.predict(KEY, b"", field, cancel_check=lambda: True)
    with zoo_restore._LOCK, pytest.raises(ValueError, match="already running"):
        dn.predict(KEY, b"", field)


@pytest.mark.parametrize("offset", [64, 594_176, 2_668_160])
def test_reject_nonfinite_verified_storage(monkeypatch, offset):
    data = bytes(offset) + np.float32(np.inf).tobytes() + bytes(MODEL.bytes - offset - 4)
    monkeypatch.setattr(dn, "MODEL", replace(MODEL, sha256=hashlib.sha256(data).hexdigest()))
    with pytest.raises(ValueError, match="Non-finite DnCNN weights"):
        dn._weights(data)


def test_known_noise_residual_on_native_grid_and_cancellation(monkeypatch):
    torch = pytest.importorskip("torch")
    data = bytes(MODEL.bytes)
    monkeypatch.setattr(dn, "MODEL", replace(MODEL, sha256=hashlib.sha256(data).hexdigest()))
    layers = dn._weights(data)
    assert len(layers) == 20 and sum(w.size + b.size for w, b in layers) == 665_921
    # One path through all 20 layers. Shift the first feature left by one
    # column to expose orientation, zero padding, ReLU and residual sign.
    for i, (w, _) in enumerate(layers):
        w[0, 0, 1, 2 if i == 0 else 1] = 1
    layers[0][1][0] = -0.5
    layers[-1][1][0] = -0.25
    monkeypatch.setattr(dn, "_weights", lambda _: layers)
    # Dyadic values after scaling keep the hand-computed response exact even
    # on CPU kernels with different float32 accumulation orders.
    y, x = np.indices((256, 256), dtype="u2")
    source = (((y + 3 * x) % 5) * 8192).T[::-1]
    source.flags.writeable = False
    before = source.copy()
    previous = torch.get_num_threads()
    small = ((y + 2 * x) % 4).astype("f4") * 1e-6 - 1e-6
    for image in (source, (source // 256).astype("u1"), small):
        low = float(image.min())
        span = float(image.max()) - low
        normalized = ((image.astype(float) - low) / (span + 1e-6)).astype("f4")
        shifted = np.pad(normalized[:, 1:], ((0, 0), (0, 1)))
        noise = np.maximum(shifted - 0.5, 0) - 0.25
        expected = low + span * np.clip(normalized - noise, 0, 1).astype(float)
        actual = dn.predict(KEY, data, image)
        np.testing.assert_array_equal(actual, expected.astype("f4"), strict=True)
        assert actual.flags.owndata and actual.flags.c_contiguous
    np.testing.assert_array_equal(source, before, strict=True)
    cancel = iter([False] * 8 + [True])
    with pytest.raises(InterruptedError):
        dn.predict(KEY, data, source, cancel_check=lambda: next(cancel))
    assert torch.get_num_threads() == previous and not zoo_restore._LOCK.locked()


def test_saturation_preserves_both_endpoints_for_asymmetric_float_ranges(monkeypatch):
    pytest.importorskip("torch")
    monkeypatch.setattr(dn, "_weights", lambda _: ())
    monkeypatch.setattr(dn, "_forward", lambda torch, layers, field, check: 3 * field - 1)
    source = np.full(MODEL.shape, -1e30, dtype="f4")
    source[:, 127:] = -1
    actual = dn.predict(KEY, b"", source)
    np.testing.assert_array_equal(actual, source, strict=True)


@pytest.mark.parametrize("defect", ["torch", "numpy", "dtype", "shape", "inf", "cancel"])
def test_worker_recovery_and_preclip_guard(monkeypatch, defect):
    torch = pytest.importorskip("torch")
    called = []

    def forward(runtime, layers, field, check):
        called.append(True)
        assert field.device.type == "cpu" and field.dtype == torch.float32
        assert field.shape == (1, 1, 256, 256) and runtime.get_num_threads() == 1
        assert not runtime.is_grad_enabled() and not runtime.is_autocast_enabled("cpu")
        if defect == "dtype":
            return field.double()
        if defect == "shape":
            return field[:, :, 1:]
        if defect == "inf":
            return torch.full_like(field, torch.inf)
        return field

    monkeypatch.setattr(dn, "_weights", lambda _: ())
    monkeypatch.setattr(dn, "_forward", forward)
    if defect == "torch":
        monkeypatch.setattr(zoo_restore, "TORCH_GIT", "wrong")
    if defect == "numpy":
        monkeypatch.setattr(zoo_restore, "NUMPY_VERSION", "wrong")
    previous = torch.get_num_threads()
    expected = InterruptedError if defect == "cancel" else ValueError
    with pytest.raises(expected, match="before clipping|runtime|cancelled"):
        dn.predict(KEY, b"", _plane(), cancel_check=lambda: defect == "cancel" and bool(called))
    assert bool(called) == (defect not in {"torch", "numpy"})
    assert torch.get_num_threads() == previous and not zoo_restore._LOCK.locked()
