"""Offline contracts. The real-field and tensor replay is scripts/qa/verify_scratch.py."""

import hashlib
import io
import zipfile
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest

from loci_engine import pinned_checkpoint
from loci_engine import zoo_scratch as scratch
from loci_engine.pinned_checkpoint import PinnedCheckpoint

ID = "scratch-unet-v3-seed42"
MEMBER = b"one designated member"
DATA = b"header" + MEMBER + b"other runs"


def _digest(data):
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def pinned(monkeypatch, tmp_path):
    spec = replace(scratch.MODEL, bytes=len(DATA), sha256=_digest(DATA))
    monkeypatch.setattr(scratch, "MODEL", spec)
    monkeypatch.setattr(scratch, "_OFFSET", 6)
    monkeypatch.setattr(scratch, "MEMBER_BYTES", len(MEMBER))
    monkeypatch.setattr(scratch, "MEMBER_SHA256", _digest(MEMBER))
    monkeypatch.setattr(pinned_checkpoint, "CHUNK_BYTES", 5)
    home = tmp_path / "managed"
    monkeypatch.setenv(pinned_checkpoint.MODEL_HOME_ENV, str(home))
    return PinnedCheckpoint(ID, spec.filename, spec.bytes, spec.sha256)


@pytest.fixture
def raw():
    y, x = np.ogrid[:2056, :2452]
    plane = ((x * 13 + y * 7) % 256).astype(np.uint8)[:, ::-1]
    plane.setflags(write=False)
    return plane


def test_exact_release_and_single_run():
    m = scratch.MODEL
    assert (m.profile_id, m.version, m.terms) == (ID, "v3.0.0", "MIT")
    assert m.url == "https://zenodo.org/api/records/23453791/files/models_unet.zip/content"
    assert m.rdf_url == "https://zenodo.org/records/23453791"
    assert m.bytes == 621_187_865
    assert m.sha256 == "107e9d7e46fd37424567c84db577b971bcd6f27b72f648e1b3a1938eea01c23f"
    assert scratch.MEMBER.endswith("/unet_black_seed42/best.pt")
    assert scratch.MEMBER_BYTES == 124_230_104
    assert scratch.MEMBER_SHA256 == (
        "945cc65360591a8f77d07a09ae560c752dfd8c6bf46efa51e3e7bd19efa5d847"
    )
    with pytest.raises(FrozenInstanceError):
        m.profile_id = "scratch"
    for wrong in ("scratch-unet-v3-seed43", "scratch", None, []):
        with pytest.raises(ValueError, match="Unknown"):
            scratch.predict(wrong, b"", None)


def test_scalar_grid_checked_before_weights(raw):
    for wrong in (
        raw.T,
        raw[None],
        raw[:640, :640],
        raw[:-1],
        raw[:, :-1],
        raw[..., None],
        np.broadcast_to(raw[..., None], (*raw.shape, 3)),
        np.zeros_like(raw),
        np.ma.array(raw, mask=False),
        raw.astype(np.uint16),
        raw.astype(np.float32),
        [[1, 2]],
    ):
        with pytest.raises(ValueError, match="uint8|nonconstant"):
            scratch.predict(ID, b"", wrong)


def test_both_hashes_and_immutable_bytes_required(pinned, monkeypatch, tmp_path):
    assert scratch._verified_member(DATA, lambda: None) == MEMBER
    for invalid in (
        DATA[:-1],
        DATA + b"!",
        DATA[:-1] + b"!",
        bytearray(DATA),
        memoryview(DATA),
        tmp_path,
        replace(pinned, namespace="other"),
        replace(pinned, sha256="0" * 64),
    ):
        with pytest.raises(ValueError, match="SHA-256|managed"):
            scratch._verified_member(invalid, lambda: None)
    monkeypatch.setattr(scratch, "MEMBER_SHA256", "0" * 64)
    with pytest.raises(ValueError, match="seed 42"):
        scratch._verified_member(DATA, lambda: None)


def test_managed_install_checks_even_unselected_bytes_and_cancels(pinned, tmp_path, raw):
    path = tmp_path / "published.zip"
    with pytest.raises(ValueError, match="Install"):
        scratch.predict(ID, pinned, raw)
    path.write_bytes(DATA)
    pinned.install(path)
    assert pinned.ready()
    assert scratch._verified_member(pinned, lambda: None) == MEMBER
    calls = 0

    def cancel():
        nonlocal calls
        calls += 1
        return calls == 5

    with pytest.raises(InterruptedError):
        scratch.predict(ID, pinned, raw, cancel_check=cancel)
    assert not scratch._LOCK.locked()
    managed = tmp_path / "managed" / ID / pinned.filename
    managed.write_bytes(DATA[:-1] + b"!")
    with pytest.raises(ValueError, match="checkpoint differs"):
        scratch._verified_member(pinned, lambda: None)
    assert not pinned.ready()
    assert path.read_bytes() == DATA


def test_numeric_storage_validation_never_loads_pickle(monkeypatch):
    torch = pytest.importorskip("torch")
    monkeypatch.setattr(torch, "load", lambda *_: pytest.fail("unexpected model deserialization"))
    for data in (b"short", np.full((64, 3, 3, 3), np.nan, "<f4").tobytes()):
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w") as z:
            z.writestr("best/data.pkl", b"unread")
            z.writestr("best/data/0", data)
        with pytest.raises(ValueError, match="storage|Nonfinite"):
            scratch._weights(content.getvalue(), lambda: None)


def test_letterbox_and_unthresholded_inverse_keep_orientation(pinned, monkeypatch, raw):
    torch = pytest.importorskip("torch")
    import cv2

    before = raw.copy()
    monkeypatch.setattr(scratch, "_weights", lambda member, _: member)
    rows, cols = np.ogrid[:640, :640]
    logits = ((rows - cols * 0.5) / 128 - 2).astype(np.float32)
    previous = torch.get_num_threads(), cv2.getNumThreads()

    def forward(x, weights, check):
        assert torch.is_inference_mode_enabled() and not torch.is_autocast_enabled("cpu")
        assert torch.get_num_threads() == cv2.getNumThreads() == 1
        assert x.device.type == "cpu" and x.dtype == torch.float32 and weights == MEMBER
        bgr = np.repeat(before[:, :, None], 3, axis=2)
        expected = cv2.resize(bgr, (640, 537), interpolation=cv2.INTER_LINEAR)
        expected = np.pad(expected, ((51, 52), (0, 0), (0, 0)))
        np.testing.assert_array_equal(
            x.numpy(), expected.transpose(2, 0, 1)[None].astype("f") / 255
        )
        return torch.from_numpy(logits)[None, None]

    monkeypatch.setattr(scratch, "_forward", forward)
    result = scratch.predict(ID, DATA, raw)
    assert set(result) == {"gap"}
    score = result["gap"]
    assert score.dtype == np.float32 and score.shape == raw.shape
    # Integer index oracle, independent of OpenCV's nearest implementation.
    y, x = np.ogrid[:2056, :2452]
    expected = torch.from_numpy(logits).sigmoid().numpy()[51 + y * 537 // 2056, x * 640 // 2452]
    np.testing.assert_array_equal(score, expected)
    np.testing.assert_array_equal(raw, before)
    assert previous == (torch.get_num_threads(), cv2.getNumThreads())
    assert not np.shares_memory(score, raw)


@pytest.mark.parametrize("failure", ["cancel", "authority", "bad-shape", "uint8", "nan", "inf"])
def test_failed_prediction_releases_cpu_and_publishes_nothing(pinned, monkeypatch, raw, failure):
    torch = pytest.importorskip("torch")
    import cv2

    previous = torch.get_num_threads(), cv2.getNumThreads()
    monkeypatch.setattr(scratch, "_weights", lambda member, _: member)
    in_forward = False

    def check():
        if in_forward and failure == "authority":
            raise PermissionError("Grant expired")
        return in_forward and failure == "cancel"

    def forward(x, weights, guard):
        nonlocal in_forward
        in_forward = True
        guard()
        if failure == "bad-shape":
            return x
        if failure == "uint8":
            return x[:, :1].byte()
        return torch.full_like(x[:, :1], float(failure))

    monkeypatch.setattr(scratch, "_forward", forward)
    error = {"cancel": InterruptedError, "authority": PermissionError}.get(failure, ValueError)
    with pytest.raises(error):
        scratch.predict(ID, DATA, raw, cancel_check=check)
    assert not scratch._LOCK.locked()
    assert previous == (torch.get_num_threads(), cv2.getNumThreads())
