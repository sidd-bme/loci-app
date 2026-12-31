import hashlib
import io
from dataclasses import FrozenInstanceError, replace
from zipfile import ZipFile

import numpy as np
import pytest
from scipy.special import expit

from loci_engine import zoo_biapy as biapy

CELLS = "biapy-multiresunet-cells"
EM = "biapy-resunetpp-mitochondria"
DATA = b"data-only test fixture"


def _fixture(monkeypatch, key=CELLS):
    profile = replace(biapy.BIAPY[key], bytes=len(DATA), sha256=hashlib.sha256(DATA).hexdigest())
    monkeypatch.setattr(biapy, "BIAPY", {key: profile})
    return profile


def _plane(height=256, width=256):
    y, x = np.ogrid[:height, :width]
    return ((y * 19 + x**2) % 4096).astype(np.uint16)


def test_catalog_is_closed_and_immutable():
    assert {k: p.artifact_id for k, p in biapy.BIAPY.items()} == {
        CELLS: "unassuming-shark",
        "biapy-multiresunet-nuclei": "modest-cow",
        "biapy-multiresunet-mitochondria": "fearless-deer",
        "biapy-resunetpp-cells": "chatty-cat",
        "biapy-resunetpp-nuclei": "self-disciplined-honeybee",
        EM: "zealous-spider",
    }
    assert len({p.sha256 for p in biapy.BIAPY.values()}) == 6
    for key, model in biapy.BIAPY.items():
        assert model.profile_id == key
        assert (model.terms, model.version) == ("CC-BY-4.0", "v0")
        assert model.url.endswith(f"/{model.artifact_id}/files/checkpoint.pth?version=v0")
        assert model.rdf_url == model.url.replace("checkpoint.pth", "rdf.yaml")
        assert len(bytes.fromhex(model.sha256)) == 32
        assert model.channels == (1 if key.endswith("mitochondria") else 2)
        with pytest.raises(FrozenInstanceError):
            model.sha256 = ""
    with pytest.raises(TypeError):
        biapy.BIAPY["new"] = biapy.BIAPY[CELLS]
    with pytest.raises(ValueError, match="Unknown"):
        biapy.predict("unassuming-shark", DATA, _plane())


@pytest.mark.parametrize(
    "image",
    [
        [[1, 2]],
        np.zeros((1, 256, 256), dtype=np.uint8),
        np.zeros((256, 256, 3), dtype=np.uint8),
        _plane(255, 256),
        _plane(256, 1025),
        _plane().astype(bool),
        _plane().astype(np.complex64),
        np.ma.array(_plane(), mask=False),
        np.full((256, 256), 1, dtype=np.uint8),
        np.full((256, 256), np.nan, dtype=np.float32),
        np.full((256, 256), -np.inf, dtype=np.float32),
    ],
)
def test_invalid_plane_rejected_before_weight_access(tmp_path, image):
    with pytest.raises(ValueError, match="BiaPy requires"):
        biapy.predict(EM, tmp_path / "missing", image)


def test_invalid_patch_statistics_fail_closed():
    for value in (np.float32(0.1), np.finfo(np.float32).max):
        patch = np.full((256, 256), value, dtype=np.float32)
        if value > 1:
            patch[::2] *= -1
        with pytest.raises(ValueError, match="statistics"):
            biapy._normalize(patch)


def test_low_variance_patch_uses_additive_epsilon_and_consistent_field_strides():
    field = np.zeros((256, 303), dtype=np.float32)
    field[::2] = 2e-6
    patch = field[:, 11:267]
    actual = biapy._normalize(patch)
    np.testing.assert_array_equal(actual, biapy._normalize(patch.copy()))
    np.testing.assert_allclose(actual[::2], 0.5, atol=2e-7, rtol=0)
    np.testing.assert_allclose(actual[1::2], -0.5, atol=2e-7, rtol=0)


def test_every_supported_field_reaches_both_edges_with_bounded_overlap():
    for length in range(256, 1025):
        starts = biapy._starts(length)
        assert starts[0] == 0 and starts[-1] + 256 == length
        assert len(starts) <= 7
        assert all(0 < b - a <= 128 for a, b in zip(starts[:-1], starts[1:], strict=True))


def test_size_digest_and_immutable_bytes_required_before_decode(monkeypatch, tmp_path):
    model = _fixture(monkeypatch)
    path = tmp_path / "checkpoint.pth"
    path.write_bytes(DATA)
    assert biapy._verified(model, path) == biapy._verified(model, DATA) == DATA
    for wrong in (DATA[:-1], DATA + b"!", DATA[::-1]):
        path.write_bytes(wrong)
        for source in (wrong, path):
            with pytest.raises(ValueError, match="size|SHA-256"):
                biapy.predict(CELLS, source, _plane())
    with pytest.raises(ValueError, match="SHA-256"):
        biapy.predict(CELLS, bytearray(DATA), _plane())
    with pytest.raises(ValueError, match="Cannot read") as error:
        biapy.predict(CELLS, tmp_path / "private-location", _plane())
    assert "private-location" not in str(error.value)


def test_weight_path_rejects_symlink_or_linked_ancestor(monkeypatch, tmp_path):
    model = _fixture(monkeypatch)
    path = tmp_path / "checkpoint.pth"
    path.write_bytes(DATA)
    link, folder = tmp_path / "link", tmp_path / "folder"
    try:
        link.symlink_to(path)
        folder.symlink_to(tmp_path, target_is_directory=True)
    except OSError as exc:
        pytest.skip(f"Symlink creation unavailable on this host: {exc}")
    for candidate in (link, folder / path.name):
        with pytest.raises((OSError, ValueError)):
            biapy._verified(model, candidate)


def test_auto_watershed_splits_touching_candidates_and_respects_background():
    foreground = np.zeros((10, 16), dtype=np.float32)
    foreground[1:9, 1:15] = 0.95
    boundary = np.zeros_like(foreground)
    boundary[:, 8] = 0.9
    labels = biapy._candidates(foreground, boundary)
    assert labels.dtype == np.uint32
    assert (labels[5, 3], labels[5, 12]) == (1, 2)
    np.testing.assert_array_equal(labels > 0, foreground > 0)
    assert not biapy._candidates(foreground, np.ones_like(boundary)).any()
    diagonal = np.eye(3, dtype=np.float32)
    split = biapy._candidates(diagonal, 1 - diagonal)
    np.testing.assert_array_equal(split.diagonal(), [1, 2, 3])


def test_native_bcyx_uses_population_sd_single_sigmoid_and_original_axes(monkeypatch, tmp_path):
    torch = pytest.importorskip("torch")
    from loci_engine import zoo_biapy_networks as networks

    _fixture(monkeypatch)
    raw = _plane()[:, ::-1]
    original = raw.copy()
    raw.setflags(write=False)
    f = raw.astype(np.float32)
    z = (f - f.mean()) / (f.std(ddof=0) + np.float32(1e-6))

    def evaluate(tensor):
        assert tensor.device.type == "cpu" and tensor.dtype == torch.float32
        assert torch.is_inference_mode_enabled() and torch.get_num_threads() == 1
        np.testing.assert_array_equal(tensor.numpy(), z[None, None])
        return torch.cat((tensor, -tensor), dim=1)

    def build(architecture, channels, content):
        assert (architecture, channels, content) == ("multiresunet", 2, DATA)
        return evaluate

    monkeypatch.setattr(networks, "network", build)
    path = tmp_path / "weights"
    path.write_bytes(DATA)
    for source in (path, DATA):
        out = biapy.predict(CELLS, source, raw)
        assert set(out) == {"foreground", "boundary", "labels"}
        expected = torch.sigmoid(torch.from_numpy(np.stack([z, -z]))).numpy()
        for i, key in enumerate(("foreground", "boundary")):
            np.testing.assert_array_equal(out[key], expected[i], strict=True)
            # Avoid compounding the rounding of two different float32 sigmoid kernels.
            sign = 1 if i == 0 else -1
            np.testing.assert_allclose(
                out[key], expit(sign * z.astype(np.float64)), atol=1e-7, rtol=0
            )
        assert out["labels"].dtype == np.uint32 and out["labels"].shape == raw.shape
        np.testing.assert_array_equal(raw, original)


def test_odd_field_is_mean_of_native_patch_probabilities_without_em_instances(monkeypatch):
    pytest.importorskip("torch")
    from loci_engine import zoo_biapy_networks as networks

    _fixture(monkeypatch, EM)
    raw = _plane(267, 391).astype(np.float32)
    monkeypatch.setattr(networks, "network", lambda *args: lambda x: x)
    out = biapy.predict(EM, DATA, raw)
    assert set(out) == {"probability"}
    total = np.zeros_like(raw, dtype=np.float64)
    visits = np.zeros_like(raw, dtype=int)
    for y in [0, 11]:
        for x in [0, 67, 135]:
            area = np.s_[y : y + 256, x : x + 256]
            patch = raw[area]
            total[area] += expit((patch - patch.mean()) / (patch.std() + np.float32(1e-6)))
            visits[area] += 1
    assert visits.min() == 1 and visits.max() == 6
    assert out["probability"].dtype == np.float32
    np.testing.assert_allclose(out["probability"], total / visits, atol=2e-7, rtol=0)


@pytest.mark.parametrize("reason", ["missing", "shape", "dtype", "infinite", "cancel", "raise"])
def test_bad_logits_or_late_cancellation_release_cpu_and_return_no_partial_field(
    monkeypatch, reason
):
    torch = pytest.importorskip("torch")
    from loci_engine import zoo_biapy_networks as networks

    _fixture(monkeypatch, EM)
    seen = []

    def evaluate(x):
        seen.append("inference")
        if reason == "missing":
            return None
        if reason == "shape":
            return x[:, :, :, :-1]
        if reason == "dtype":
            return x.double()
        if reason == "infinite":
            return x.fill_(float("inf"))
        return x

    def check():
        if seen and reason == "raise":
            raise InterruptedError("authority revoked")
        return bool(seen) and reason == "cancel"

    monkeypatch.setattr(networks, "network", lambda *args: evaluate)
    previous = torch.get_num_threads()
    with pytest.raises(InterruptedError):
        biapy.predict(EM, b"", _plane(), cancel_check=lambda: True)
    with pytest.raises(InterruptedError if reason in ("cancel", "raise") else ValueError):
        biapy.predict(EM, DATA, _plane(256, 300), cancel_check=check)
    assert seen == ["inference"]
    assert not biapy._LOCK.locked() and torch.get_num_threads() == previous


def test_cancellation_after_network_construction_prevents_forward_pass(monkeypatch):
    pytest.importorskip("torch")
    from loci_engine import zoo_biapy_networks as networks

    _fixture(monkeypatch, EM)
    loaded = []

    def build(*args):
        loaded.append(True)
        return lambda x: pytest.fail("Cancellation should prevent inference")

    monkeypatch.setattr(networks, "network", build)
    with pytest.raises(InterruptedError):
        biapy.predict(EM, DATA, _plane(), cancel_check=lambda: bool(loaded))
    assert loaded and not biapy._LOCK.locked()


@pytest.mark.parametrize("bad", [None, "nonfinite", "size"])
def test_loader_only_reads_numeric_slots_with_graph_owned_shapes(monkeypatch, bad):
    torch = pytest.importorskip("torch")
    from loci_engine import zoo_biapy_networks as networks

    monkeypatch.setattr(networks, "_MultiResUNet", lambda n: torch.nn.Conv2d(1, n, 1))
    monkeypatch.setattr(torch, "load", lambda *a, **k: pytest.fail("No object deserializer"))
    stream = io.BytesIO()
    with ZipFile(stream, "w") as archive:
        archive.writestr("checkpoint/byteorder", "little")
        archive.writestr("checkpoint/data.pkl", b"unused")
        archive.writestr("checkpoint/version", "3\n")
        archive.writestr("checkpoint/.data/serialization_id", b"unused")
        value = np.float32(np.nan if bad == "nonfinite" else 2)
        archive.writestr("checkpoint/data/0", value.tobytes())
        archive.writestr("checkpoint/data/1", b"" if bad == "size" else np.float32(3).tobytes())
    read = ZipFile.read

    def numeric_only(archive, member):
        name = member if isinstance(member, str) else member.filename
        assert name in ("checkpoint/byteorder", "checkpoint/data/0", "checkpoint/data/1")
        return read(archive, member)

    monkeypatch.setattr(ZipFile, "read", numeric_only)
    if bad is None:
        net = networks.network("multiresunet", 1, stream.getvalue())
        assert not net.training and net.weight.device.type == "cpu"
        assert net.weight.item() == 2 and net.bias.item() == 3
    else:
        with pytest.raises(ValueError, match="storage|Non-finite"):
            networks.network("multiresunet", 1, stream.getvalue())


def test_checkpoint_order_is_fixed_including_batchnorm_buffers():
    torch = pytest.importorskip("torch")
    from loci_engine.zoo_biapy_networks import _MultiResUNet, _ResUNetPP

    with torch.device("meta"):
        for cls, expected in (
            (_MultiResUNet, "46b29b72fac6076763758b0ccc2300a8ef19c61f0800af50e6d71a6115789012"),
            (_ResUNetPP, "9137f0b1a5bad259ca4f3d288908fc7d1337329c3ab27887bde93b8c18ecc923"),
        ):
            slots = cls(2).state_dict()
            layout = "\n".join(f"{k}|{v.dtype}|{tuple(v.shape)}" for k, v in slots.items())
            assert hashlib.sha256(layout.encode()).hexdigest() == expected
