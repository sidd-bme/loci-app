"""Offline SubCellSeg contracts. Real-data replay is in scripts/qa/verify_subcell.py."""

import hashlib
import math
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest
from scipy.special import expit

from loci_engine import instanseg_backend as runtime
from loci_engine import zoo_subcell as model
from loci_engine import zoo_subcell_network as graph

ID = "subcell-3d"
DATA = b"test-only checkpoint byte contract"
SHAPE = (32, 128, 128)


def _block(dtype=np.uint16):
    z, y, x = np.ogrid[:32, :128, :128]
    return ((1024 * z + 37 * y + x * x) % 65536).astype(dtype)


@pytest.fixture
def pinned(monkeypatch):
    spec = replace(model.MODELS[ID], bytes=len(DATA), sha256=hashlib.sha256(DATA).hexdigest())
    monkeypatch.setattr(model, "MODELS", {ID: spec})


@pytest.fixture
def cpu(monkeypatch, pinned):
    torch = pytest.importorskip("torch")
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: (torch, {}))
    return torch


def test_one_immutable_structure_agnostic_release():
    assert list(model.MODELS) == [ID]
    spec = model.MODELS[ID]
    assert (spec.profile_id, spec.artifact_id, spec.version) == (
        ID,
        "AllenCell/SubCellSeg",
        "weights-v1",
    )
    origin = "https://github.com/AllenCell/SubCellSeg/releases/"
    assert spec.url == origin + "download/weights-v1/subcellseg_v1.pt"
    assert spec.rdf_url == origin + "tag/weights-v1"
    assert spec.bytes == 66_716_405
    assert spec.sha256 == "858689a3c2fcdf84422c5b375011ad2d822bd8fc556e2ebe48b49603fef89300"
    assert spec.shape == SHAPE and spec.reference_spacing_um == (0.29, 0.108, 0.108)
    assert spec.outputs == ("foreground",)
    assert spec.dtypes == ("uint8", "uint16", "float32")
    with pytest.raises(FrozenInstanceError):
        spec.name = "modified"
    with pytest.raises(TypeError):
        model.MODELS["new"] = spec
    for wrong in (None, [], "weights-v1", "TJP1", "subcell-3D"):
        with pytest.raises(ValueError, match="Unknown"):
            model.predict(wrong, DATA, None)


def test_refuse_invalid_samples_before_weight_access():
    block = _block()
    for bad in (
        None,
        [[0, 1]],
        block[0],
        block[None],
        block.transpose(1, 2, 0),
        block[:-1],
        block[:, :, :127],
        np.ma.array(block, mask=False),
        np.zeros(SHAPE, np.uint16),
        block.astype(bool),
        block.astype("i4"),
        block.astype("f8"),
    ):
        with pytest.raises(ValueError, match="ZYX|nonconstant"):
            model.predict(ID, b"", bad)
    for invalid in (np.nan, -np.inf, np.inf):
        data = block.astype(np.float32)
        data[-1, -1, -1] = invalid
        with pytest.raises(ValueError, match="finite"):
            model.predict(ID, b"", data)


def test_pin_before_runtime_and_no_mutable_snapshot(pinned, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: pytest.fail("ran"))
    for bad in (DATA[1:], DATA + b"!", DATA[::-1], bytearray(DATA), memoryview(DATA), tmp_path):
        with pytest.raises(ValueError, match="SHA-256") as error:
            model.predict(ID, bad, _block())
        assert str(tmp_path) not in str(error.value)
    with pytest.raises(InterruptedError):
        model.predict(ID, b"", None, cancel_check=lambda: True)
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        model.predict(ID, DATA, _block())


@pytest.mark.parametrize("dtype", ["uint8", ">u2", "float32"])
def test_read_only_zyx_population_zscore_and_one_sigmoid(cpu, monkeypatch, dtype):
    raw = _block(dtype)[::-1, ::-1, :]
    raw.setflags(write=False)
    saved = raw.copy()
    expected = raw.astype(np.float64)
    expected = (expected - expected.mean()) / expected.std()

    def forward(data, x, check):
        assert data is DATA and x.shape == (1, 1, *SHAPE)
        assert cpu.is_inference_mode_enabled() and cpu.are_deterministic_algorithms_enabled()
        assert not cpu.is_autocast_enabled("cpu") and cpu.get_num_threads() == 1
        assert x.dtype == cpu.float32 and x.device.type == "cpu" and x.is_contiguous()
        np.testing.assert_allclose(x.numpy()[0, 0], expected, atol=8e-7, rtol=0)
        return x.mul_(1.5).sub_(0.25)

    monkeypatch.setattr(graph, "forward", forward)
    result = model.predict(ID, DATA, raw)
    assert list(result) == ["foreground"]
    scores = result["foreground"]
    assert scores.dtype == np.float32 and scores.shape == SHAPE
    np.testing.assert_array_equal(saved, raw)
    np.testing.assert_allclose(scores, expit(expected * 1.5 - 0.25), atol=3e-7, rtol=0)


@pytest.mark.parametrize("failure", ["type", "shape", "dtype", "nan", "inf", "cancel", "revoke"])
def test_invalid_logits_and_cancellation_restore_cpu_state(cpu, monkeypatch, failure):
    entered = False

    def forward(data, x, check):
        nonlocal entered
        entered = True
        if failure == "type":
            return None
        if failure == "shape":
            return x[:, :, :-1]
        if failure == "dtype":
            return x.double()
        if failure in ("inf", "nan"):
            return x.fill_(float(failure))
        return x

    def check():
        if entered and failure == "revoke":
            raise PermissionError("revoked")
        return entered and failure == "cancel"

    monkeypatch.setattr(graph, "forward", forward)
    before = cpu.get_num_threads(), cpu.are_deterministic_algorithms_enabled()
    error = {"cancel": InterruptedError, "revoke": PermissionError}.get(failure, ValueError)
    with pytest.raises(error):
        model.predict(ID, DATA, _block(), cancel_check=check)
    assert entered and not runtime._EXECUTION_LOCK.locked()
    assert before == (cpu.get_num_threads(), cpu.are_deterministic_algorithms_enabled())


def test_nonfinite_float32_statistics_rejected(cpu, monkeypatch):
    monkeypatch.setattr(graph, "forward", lambda *_: pytest.fail("invalid block reached graph"))
    raw = np.full(SHAPE, np.finfo("f4").max, np.float32)
    raw[0] = 0
    with pytest.raises(ValueError, match="statistics"):
        model.predict(ID, DATA, raw)


@pytest.mark.parametrize("stride", [1, 2])
@pytest.mark.parametrize("depth", [8, 9])
def test_real_z_neighbors_at_every_slab_boundary(cpu, monkeypatch, depth, stride):
    rng = np.random.default_rng(123)
    image = cpu.from_numpy(rng.standard_normal((1, 3, depth, 11, 13), dtype=np.float32))
    kernel = cpu.from_numpy(rng.standard_normal((4, 3, 3, 3, 3), dtype=np.float32))
    with runtime._torch_cpu_execution(cpu):
        full = cpu.nn.functional.conv3d(image, kernel, stride=stride, padding=1)
        for size in (1, 2, 3):
            calls = []
            monkeypatch.setattr(graph, "_SLAB_ELEMENTS", size * 3 * math.prod(full.shape[3:]))
            slab = graph._conv3(image, kernel, stride, lambda calls=calls: calls.append(True))
            assert len(calls) == math.ceil(full.shape[2] / size)
            cpu.testing.assert_close(slab, full, rtol=1e-6, atol=2e-6)

        def stop():
            raise InterruptedError

        with pytest.raises(InterruptedError):
            graph._conv3(image, kernel, stride, stop)


def test_span_reader_is_numeric_and_rejects_nonfinite_values(cpu):
    values = np.array([np.nan, 0.75, -0.5, np.inf], dtype="<f4").tobytes()
    np.testing.assert_array_equal(graph._tensor(values, 4, (1, 2)).numpy(), [[0.75, -0.5]])
    for offset in (0, 8):
        with pytest.raises(ValueError, match="Non-finite"):
            graph._tensor(values, offset, (2,))


def test_full_topology_uses_each_storage_once_on_reduced_spatial_grid(cpu, monkeypatch):
    # Only exercise the fixed wiring here. The public numerical replay
    # checks all named weights and every voxel on the real supported grid.
    seen = {}

    def read(data, offset, shape):
        assert offset not in seen and offset % 64 == 0
        seen[offset] = math.prod(shape)
        value = cpu.zeros(shape, dtype=cpu.float32)
        if len(shape) == 1:
            value.fill_(1.0 if shape != (1,) else -3.0)
        return value

    monkeypatch.setattr(graph, "_tensor", read)
    with runtime._torch_cpu_execution(cpu):
        x = cpu.zeros(1, 1, 16, 16, 32, dtype=cpu.float32)
        logits = graph.forward(DATA, x, lambda: None)
        assert logits.shape == x.shape and (logits == -3).all()
    assert len(seen) == 75 and sum(seen.values()) == 16_670_177
    offsets = sorted(seen)
    assert offsets[0] == 20608 and offsets[-1] == 66710784
    for a, b in zip(offsets[:-1], offsets[1:], strict=True):
        assert a + 4 * seen[a] + 128 == b
