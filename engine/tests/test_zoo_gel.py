"""GelGenie numerical and trust boundaries. Public-weight parity is in zoo_gel_verify.py."""

import hashlib
import io
import os
import zipfile
from dataclasses import FrozenInstanceError, replace
from pathlib import Path

import numpy as np
import pytest

from loci_engine import zoo_gel as gel
from loci_engine import zoo_gel_network as network

UNIVERSAL = "gelgenie-universal-v1"
FINETUNED = "gelgenie-finetuned-v1"
SAMPLE = np.arange(34 * 67, dtype=np.uint8).reshape(34, 67)


def test_authorized_records_are_fixed_and_distinct():
    assert set(gel.GELS) == {UNIVERSAL, FINETUNED}
    assert gel.GELS[UNIVERSAL].sha256 != gel.GELS[FINETUNED].sha256
    for profile, artifact, length in (
        (UNIVERSAL, "self-disciplined-blowfish", 57_594_684),
        (FINETUNED, "trustworthy-llama", 57_603_174),
    ):
        spec = gel.GELS[profile]
        assert spec.profile_id == profile and spec.artifact_id == artifact
        assert spec.version == "v0" and spec.terms == "Apache-2.0"
        assert spec.bytes == length and len(bytes.fromhex(spec.sha256)) == 32
        base = f"https://hypha.aicell.io/bioimage-io/artifacts/{artifact}/files"
        assert spec.url == f"{base}/{spec.filename}?version=v0"
        assert spec.rdf_url == f"{base}/rdf.yaml?version=v0"
        with pytest.raises(FrozenInstanceError):
            spec.sha256 = ""
        with pytest.raises(TypeError):
            gel.GELS[profile] = None
    with pytest.raises(ValueError, match="profile"):
        gel.predict("trustworthy-llama", b"", SAMPLE)


@pytest.fixture
def checkpoint(monkeypatch, tmp_path):
    data = b"test numerical weights"
    sample = replace(gel.GELS[UNIVERSAL], sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
    monkeypatch.setattr(gel, "GELS", {UNIVERSAL: sample})
    path = tmp_path / "weights.pt"
    path.write_bytes(data)
    return sample, data, path


def test_snapshot_verifies_bytes_and_path_before_opening_any_archive(checkpoint, monkeypatch):
    spec, data, path = checkpoint
    monkeypatch.setattr(zipfile, "ZipFile", lambda *_: pytest.fail("parsed before verification"))
    assert gel._verified(spec, path) == gel._verified(spec, data) == data
    for bad in (data[:-1], data[::-1], data + b"!"):
        path.write_bytes(bad)
        with pytest.raises(ValueError):
            gel.predict(UNIVERSAL, path, SAMPLE)
        with pytest.raises(ValueError, match="SHA-256"):
            gel.predict(UNIVERSAL, bad, SAMPLE)
    with pytest.raises(ValueError, match="immutable bytes"):
        gel.predict(UNIVERSAL, bytearray(data), SAMPLE)
    with pytest.raises(ValueError, match="absolute"):
        gel.predict(UNIVERSAL, Path("weights.pt"), SAMPLE)
    with pytest.raises(ValueError, match="^Cannot read the selected GelGenie checkpoint$"):
        gel.predict(UNIVERSAL, path.with_name("missing-weights.pt"), SAMPLE)


@pytest.mark.skipif(os.name == "nt", reason="Creating symlinks may require Windows privileges")
def test_snapshot_rejects_symlinks_including_parents(checkpoint):
    spec, _, path = checkpoint
    link = path.with_name("link")
    link.symlink_to(path)
    with pytest.raises(ValueError):
        gel._verified(spec, link)
    parent = path.with_name("linked-parent")
    parent.symlink_to(path.parent, target_is_directory=True)
    with pytest.raises(ValueError):
        gel._verified(spec, parent / path.name)


@pytest.mark.parametrize(
    ("shape", "dtype"),
    [
        ((32,), np.float32),
        ((64, 64, 3), np.uint8),
        ((2, 32, 32), np.uint16),
        ((31, 32), np.uint16),
        ((32, 4097), np.uint8),
        ((2049, 4096), np.uint8),
        ((32, 32), np.bool_),
        ((32, 32), np.int16),
        ((32, 32), np.float64),
    ],
)
def test_rejects_unsupported_grid_before_snapshot(shape, dtype):
    invalid = np.broadcast_to(np.zeros((), dtype=dtype), shape)
    with pytest.raises(ValueError, match="plane"):
        gel.predict(UNIVERSAL, b"", invalid)


@pytest.mark.parametrize("value", [np.nan, np.inf, -np.inf, -0.01, 1.01])
def test_float32_pixels_must_be_normalized(value):
    x = SAMPLE.astype(np.float32) / 255
    x[5, 8] = value
    with pytest.raises(ValueError, match="finite"):
        gel.predict(UNIVERSAL, b"", x, invert=True)


def test_explicit_polarity_and_immutable_strided_inputs():
    raw = SAMPLE[::-1, ::-1].copy()[:, ::-1]
    original = raw.copy()
    raw.flags.writeable = False
    np.testing.assert_array_equal(gel._normalize(raw, False), original.astype(np.float32) / 255)
    np.testing.assert_array_equal(
        gel._normalize(255 - raw, True), gel._normalize(raw, False), strict=True
    )
    unit = raw.astype(np.float32) / 256
    np.testing.assert_array_equal(gel._normalize(unit, True), 1 - unit)
    np.testing.assert_array_equal(raw, original)
    with pytest.raises(ValueError, match="boolean"):
        gel.predict(UNIVERSAL, b"", raw, invert="false")
    with pytest.raises(ValueError, match="plane"):
        gel.predict(UNIVERSAL, b"", np.ma.array(raw, mask=raw == 0))


def test_percentile_scaling_is_plane_wide_and_flat_ranges_fail_closed():
    raw = 1000 + np.arange(2048, dtype=np.uint16).reshape(32, 64)
    raw[0, 0], raw[-1, -1] = 0, 65535
    expected = np.clip((raw.astype(float) - 1002.047) / (3044.953 - 1002.047), 0, 1)
    scaled = gel._normalize(raw, False)
    assert scaled.dtype == np.float32 and not np.shares_memory(raw, scaled)
    np.testing.assert_allclose(scaled, expected, rtol=0, atol=1e-7)
    np.testing.assert_array_equal(gel._normalize(65535 - raw, True), scaled)
    raw.fill(12)
    raw[0, 0] = 0
    with pytest.raises(ValueError, match="percentile"):
        gel._normalize(raw, False)
    for dtype in (np.uint8, np.float32):
        with pytest.raises(ValueError, match="nonconstant"):
            gel._normalize(np.ones((32, 64), dtype=dtype), False)


def test_strict_logit_comparison_diagonal_connectivity_and_no_size_filter():
    logits = np.zeros((2, 5, 7), dtype=np.float32)
    logits[1, 1, 1] = 2
    logits[1, 2, 2] = 1
    logits[1, 4, 5] = 1e-10
    logits[0, 4, 6] = 4
    result = gel._decode(logits, (5, 7))
    expected = np.zeros((5, 7), dtype=np.uint32)
    expected[1, 1] = expected[2, 2] = 1
    expected[4, 5] = 2
    np.testing.assert_array_equal(result["labels"], expected, strict=True)
    assert result["probability"].dtype == np.float32
    assert result["probability"][4, 5] == 0.5
    np.testing.assert_allclose(
        result["probability"], 1 / (1 + np.exp(logits[0] - logits[1])), atol=1e-7
    )
    assert not gel._decode(np.zeros_like(logits), (5, 7))["labels"].any()
    for bad in (logits.astype(float), logits[:, :, :-1], np.full_like(logits, np.nan)):
        with pytest.raises(ValueError, match="logits"):
            gel._decode(bad, (5, 7))


def test_tile_context_is_stride_aligned_and_covers_each_output_once():
    for size in range(32, gel.MAX_SIDE + 1, 32):
        cursor = 0
        for start, stop, first, last in network._spans(size):
            assert start == cursor
            assert 0 <= first <= start < stop <= last <= size
            assert first % 32 == last % 32 == 0
            assert last - first <= network._TILE
            assert first == 0 or start - first >= 311
            assert last == size or last - stop >= 280
            cursor = stop
        assert cursor == size


def test_row_stripes_reproduce_full_convolution(monkeypatch):
    torch = pytest.importorskip("torch")
    generator = torch.Generator().manual_seed(614)
    x = torch.randn((1, 3, 25, 17), generator=generator)
    w = torch.randn((2, 3, 3, 3), generator=generator)
    b = torch.tensor([0.2, 0.4])
    expected = torch.nn.functional.conv2d(x, w, b, padding=1)
    for rows in (1, 4, 11):
        monkeypatch.setattr(network, "_STRIPE_ELEMENTS", rows * 3 * 17)
        torch.testing.assert_close(network._conv(x, w, b), expected, atol=2e-6, rtol=1e-6)


def test_no_pickle_or_script_and_wrong_storage_is_rejected(monkeypatch):
    torch = pytest.importorskip("torch")
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("sample/data.pkl", b"unneeded metadata")
        z.writestr("sample/data/0", b"x" * 32)
    monkeypatch.setattr(torch, "load", lambda *_: pytest.fail("checkpoint deserialized"))
    monkeypatch.setattr(torch.jit, "load", lambda *_: pytest.fail("script loaded"))
    monkeypatch.setattr(zipfile.ZipFile, "read", lambda *_: pytest.fail("unexpected ZIP read"))
    with pytest.raises(ValueError, match="storage"):
        network._weights(archive.getvalue(), "sample")


@pytest.mark.parametrize("mismatch", ["torch", "commit", "cuda"])
def test_runtime_mismatch_prevents_weight_parsing(checkpoint, monkeypatch, mismatch):
    torch = pytest.importorskip("torch")
    _, data, _ = checkpoint
    if mismatch == "torch":
        monkeypatch.setattr(torch, "__version__", "2.13.0+cu126")
    elif mismatch == "commit":
        monkeypatch.setattr(torch.version, "git_version", "0" * 40)
    else:
        monkeypatch.setattr(torch.version, "cuda", "12.6")
    monkeypatch.setattr(network, "_weights", lambda *_: pytest.fail("wrong runtime"))
    with pytest.raises(ValueError, match="CPU PyTorch"):
        gel.predict(UNIVERSAL, data, SAMPLE)


@pytest.mark.parametrize("use_bytes", [False, True])
def test_native_grid_cancellation_and_cpu_restore(checkpoint, monkeypatch, use_bytes):
    torch = pytest.importorskip("torch")
    spec, data, path = checkpoint
    source = data if use_bytes else path
    calls = []
    previous_threads = torch.get_num_threads()

    def forward(tile, weights, check):
        assert torch.get_num_threads() == 1 and not torch.is_grad_enabled()
        assert tile.device.type == "cpu" and weights == (data, Path(spec.filename).stem)
        assert tuple(tile.shape) == (1, 1, 64, 96)
        np.testing.assert_array_equal(
            tile[0, 0].numpy(), np.pad(SAMPLE.astype(np.float32) / 255, ((15, 15), (14, 15)))
        )
        calls.append(True)
        return np.stack([np.full_like(tile[0, 0].numpy(), 0.5), tile[0, 0].numpy()])

    monkeypatch.setattr(network, "_weights", lambda snapshot, name: (snapshot, name))
    monkeypatch.setattr(network, "_forward", forward)
    with pytest.raises(InterruptedError):
        gel.predict(UNIVERSAL, source, SAMPLE, cancel_check=lambda: True)
    assert not calls
    with pytest.raises(InterruptedError):
        gel.predict(UNIVERSAL, source, SAMPLE, cancel_check=lambda: bool(calls))
    assert len(calls) == 1 and torch.get_num_threads() == previous_threads
    result = gel.predict(UNIVERSAL, source, SAMPLE)
    assert torch.get_num_threads() == previous_threads
    np.testing.assert_array_equal(result["labels"] != 0, SAMPLE > 127)
    assert result["probability"].shape == SAMPLE.shape
