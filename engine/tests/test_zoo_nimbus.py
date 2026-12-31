"""Nimbus without external files. The pinned real-field replay is in scripts/qa."""

import hashlib
import json
import math
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace

import numpy as np
import pytest

from loci_engine import instanseg_backend as runtime
from loci_engine import zoo_nimbus as model
from loci_engine import zoo_nimbus_network as net

DATA = b"test-only"
OPTIONS = {"marker": "mIF membrane", "single_field_dataset": True}


def _input():
    image = np.arange(64 * 96, dtype=np.uint16).reshape(64, 96)
    image[0:20, 10:] = 0
    labels = np.zeros_like(image, dtype=np.int64)
    labels[:30, :37] = 97
    labels[10:40, 37:50] = 2
    labels[42:59, 40:77] = 2**31 - 1
    labels[63, 95] = 11  # No interior after erosion. Still a scored object.
    return image, labels


@pytest.fixture
def pinned(monkeypatch):
    spec = replace(model.MODEL, bytes=len(DATA), sha256=hashlib.sha256(DATA).hexdigest())
    monkeypatch.setattr(model, "MODEL", spec)


@pytest.fixture
def cpu(pinned, monkeypatch):
    torch = pytest.importorskip("torch")
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: (torch, {"device": "cpu"}))
    return torch


def test_lazy_pinned_release():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys; from loci_engine import zoo_nimbus, zoo_nimbus_network; "
            "assert not {'torch','torchvision','onnx','cv2','nimbus_inference'}"
            " & sys.modules.keys()",
        ],
        check=True,
    )
    m = model.MODEL
    base = "https://huggingface.co/JLrumberger/Nimbus-Inference"
    revision = "3affc9e774d68408701e44ed6136b1e13503c639"
    assert m.url == f"{base}/resolve/{revision}/V1.pt"
    assert m.rdf_url == f"{base}/tree/{revision}"
    assert (m.profile_id, m.terms, m.bytes) == ("nimbus-v1", "MIT", 142_552_114)
    assert "whole-cell IDs" in m.domain
    assert "0.999 quantile of positive pixels" in m.processing
    assert "half-resolution release TTA" in m.processing
    assert m.sha256 == "0651a3852fbafc03be415a1ec80ef947cc1913a081cf0bc649301ade887a82a9"
    with pytest.raises(FrozenInstanceError):
        m.terms = "modified"
    assert len(net._TENSORS) == 154
    assert sum(bool(shape) for _, shape in net._TENSORS) == 136
    assert sum(math.prod(shape) for _, shape in net._TENSORS if shape) == 35_619_585
    end = 0
    for offset, shape in sorted(net._TENSORS):
        assert end < offset and offset % 64 == 0
        end = offset + (math.prod(shape) * 4 if shape else 8)
    assert end == 142_530_824 < m.bytes


def test_numeric_storage_order_including_transposed_kernel(cpu):
    # The released transpose kernel has logical IOYX axes in physical YXOI storage.
    values = np.arange(2 * 2 * 128 * 256, dtype="<f4").reshape(2, 2, 128, 256)
    data = bytes(24_704) + values.tobytes()
    tensor = net._tensor(data, 100)
    assert tensor.is_contiguous() and tensor.device.type == "cpu"
    np.testing.assert_array_equal(tensor.numpy(), values.transpose(3, 2, 0, 1), strict=True)
    with pytest.raises(ValueError, match="training counters"):
        net._tensor(data, 8)


def test_require_explicit_scope_and_pinned_bytes_before_runtime(pinned, monkeypatch):
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: pytest.fail("runtime"))
    for bad in ("", None, True, " x", "x\n", "x/y", "x\\y", "x" * 97, "..."):
        with pytest.raises(ValueError, match="marker"):
            model.predict(DATA, *_input(), marker=bad, single_field_dataset=True)
    for bad in (False, 1, None, "yes", np.bool_(True)):
        with pytest.raises(ValueError, match="complete"):
            model.predict(DATA, *_input(), marker="CD3", single_field_dataset=bad)
    for data in (DATA[:-1], DATA + b"!", DATA[::-1], bytearray(DATA), memoryview(DATA), None):
        with pytest.raises(ValueError, match="SHA-256"):
            model.predict(data, None, None, **OPTIONS)
    with pytest.raises(InterruptedError):
        model.predict(b"", None, None, **OPTIONS, cancel_check=lambda: True)
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        model.predict(DATA, *_input(), **OPTIONS)


@pytest.mark.parametrize("dtype", ["uint8", ">u2", "float32"])
def test_release_normalization_and_registered_inner_edges(dtype):
    import cv2
    from skimage.segmentation import find_boundaries

    image, cells = _input()
    image = image.astype(dtype)[::-1, ::-1]
    cells = cells[::-1, ::-1]
    image.flags.writeable = cells.flags.writeable = False
    prepared, labels, meta = model._prepare(image, cells)
    field = image.astype(np.float32)
    factor = float(np.quantile(field[field > 0].astype(np.float64), 0.999))
    assert meta["normalization_value"] == pytest.approx(factor, abs=1e-10, rel=0)
    assert meta["model_interior_objects"] == 3
    expected_mask = (cells > 0) & ~find_boundaries(cells.astype(np.uint32), mode="inner")
    np.testing.assert_array_equal(prepared[1], expected_mask[::2, ::2])
    expected = cv2.resize((field / factor).clip(0, 1), (48, 32))
    np.testing.assert_allclose(prepared[0], expected, rtol=0, atol=1.2e-7)
    assert prepared.shape == (2, 32, 48) and prepared.dtype == np.float32
    assert meta["source_sha256"] == hashlib.sha256(image.tobytes()).hexdigest()
    assert meta["labels_uint32_sha256"] == hashlib.sha256(labels).hexdigest()
    np.testing.assert_array_equal(labels, cells)
    assert not np.shares_memory(image, prepared) and not np.shares_memory(cells, labels)


def test_reject_bad_samples_before_runtime(monkeypatch, pinned):
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: pytest.fail("runtime"))
    x, y = _input()
    for bad in (
        None,
        x[:32],
        x[:-1],
        x[None],
        x[..., None],
        np.dstack((x, x, x)),
        np.broadcast_to(x[0], (2**24, 96)),
        np.ma.array(x),
        x.astype(bool),
        x.astype("f8"),
        x.astype("i2"),
        np.ones_like(x),
        np.zeros_like(x),
    ):
        with pytest.raises(ValueError, match="marker"):
            model.predict(DATA, bad, y, **OPTIONS)
    for bad in (
        None,
        y.T,
        y[None],
        y[..., None],
        y.astype("f4"),
        y.astype(bool),
        np.ma.array(y),
        np.zeros_like(y),
        np.full_like(y, -1),
        y + 1,
        np.full_like(y, 2**64 - 1, dtype=np.uint64),
        np.eye(64, 96, dtype=np.uint16),
    ):
        with pytest.raises(ValueError, match="labels|IDs|interior"):
            model.predict(DATA, x, bad, **OPTIONS)
    for bad in (np.inf, -np.inf, np.nan, -0.1):
        broken = x.astype("f4")
        broken[5, 5] = bad
        with pytest.raises(ValueError, match="finite"):
            model.predict(DATA, broken, y, **OPTIONS)


def test_release_rotations_flips_mean_and_unmodified_sparse_ids(cpu, monkeypatch):
    image, labels = _input()
    views = []

    def view(data, x, check):
        assert data is DATA and x.device.type == "cpu" and cpu.is_inference_mode_enabled()
        assert cpu.get_num_threads() == 1 and cpu.are_deterministic_algorithms_enabled()
        views.append(x[0].numpy())
        return cpu.roll(x[:, :1], shifts=1, dims=2)

    monkeypatch.setattr(net, "forward", view)
    result = model.predict(DATA, image, labels, **OPTIONS)
    a = model._prepare(image, labels)[0]
    rotation = np.rot90(a, 3, (1, 2))
    fy, fx = a[:, ::-1], a[:, :, ::-1]
    for actual, expected in zip(views, [rotation, fy, fx], strict=True):
        np.testing.assert_array_equal(actual, expected)
    r = np.rot90(np.roll(rotation[0], 1, 0), -3)
    v = np.flip(np.roll(fy[0], 1, 0), 0)
    h = np.flip(np.roll(fx[0], 1, 0), 1)
    field = np.mean([r, r, r, r, v, h], axis=0).repeat(2, 0).repeat(2, 1)
    ids = np.array([2, 11, 97, 2**31 - 1], np.uint32)
    np.testing.assert_array_equal(result.object_ids, ids, strict=True)
    expected = np.array([field[labels == i].mean(dtype=np.float64) for i in ids])
    np.testing.assert_array_equal(result.scores, expected, strict=True)
    for vector in (result.scores, result.object_ids):
        with pytest.raises(ValueError):
            vector.setflags(write=True)
    meta = json.loads(json.dumps(result.metadata, allow_nan=False))
    assert meta["marker"] == OPTIONS["marker"] and meta["object_count"] == 4
    assert meta["scores_sha256"] == hashlib.sha256(expected).hexdigest()
    assert meta["object_ids_sha256"] == hashlib.sha256(ids).hexdigest()
    assert meta["tta"] == ["rot270"] * 4 + ["flip_y", "flip_x"]


def test_all_foreground_includes_first_id_and_averages_in_float64():
    cells = np.array([[92, 92, 92], [2, 2, 2]], dtype=np.uint32)
    field = np.array([[1, 1e-8, 1e-8], [0.25, 0.5, 0.75]], dtype=np.float32)
    ids, means = model._aggregate(cells, field)
    np.testing.assert_array_equal(ids, [2, 92])
    np.testing.assert_array_equal(means, field.mean(axis=1, dtype=np.float64)[::-1])
    for bad in (field.T, field.astype("f8"), field * 2, field * np.nan):
        with pytest.raises(ValueError, match="score field"):
            model._aggregate(cells, bad)


def test_invalid_outputs_and_cancel_restore_runtime(cpu, monkeypatch):
    threads = cpu.get_num_threads()
    deterministic = cpu.are_deterministic_algorithms_enabled()
    for bad in (None, -0.01, 1.0001, float("inf"), float("nan"), "shape", "dtype"):

        def forward(_data, x, _check, bad=bad):
            if bad is None:
                return None
            if bad == "shape":
                return x
            if bad == "dtype":
                return x[:, :1].double()
            return cpu.full_like(x[:, :1], bad)

        monkeypatch.setattr(net, "forward", forward)
        with pytest.raises(ValueError, match="prediction"):
            model.predict(DATA, *_input(), **OPTIONS)
        assert not runtime._EXECUTION_LOCK.locked()
    monkeypatch.setattr(net, "forward", lambda _w, x, _check: x[:, :1])
    for n in (2, 4, 6, 7):
        with pytest.raises(InterruptedError):
            model.predict(
                DATA, *_input(), **OPTIONS, cancel_check=iter([False] * n + [True]).__next__
            )
        assert not runtime._EXECUTION_LOCK.locked()
        assert threads == cpu.get_num_threads()
        assert deterministic == cpu.are_deterministic_algorithms_enabled()


def test_reflected_strips_have_real_neighbors(cpu, monkeypatch):
    x = cpu.arange(2 * 11 * 9, dtype=cpu.float32).reshape(1, 2, 11, 9)
    w = cpu.arange(36, dtype=cpu.float32).reshape(2, 2, 3, 3)
    bias = cpu.tensor([1.0, 2.0])
    monkeypatch.setattr(net, "_STRIP_ELEMENTS", 2 * 9 * 3)
    calls = []
    f = cpu.nn.functional
    expected = f.conv2d(f.pad(x, (1, 1, 1, 1), mode="reflect"), w, bias)
    actual = net._reflect_conv(x, w, bias, lambda: calls.append(1))
    assert len(calls) == 4
    cpu.testing.assert_close(actual, expected, rtol=0, atol=0)


def test_residual_paths_and_skip_order_without_external_weights(cpu, monkeypatch):
    # Reduce hidden widths to one. Keep the V1 storage IDs, skip order,
    # number of scales and operations, with known residual projections.
    params = {}

    def block(start, projection):
        params[start] = cpu.tensor(projection).reshape(1, -1, 1, 1)
        params[start + 1] = cpu.zeros(1)
        for layer in (start + 2, start + 9):
            params[layer] = cpu.zeros(1, 1, 3, 3)
            for j in range(1, 6):
                params[layer + j] = cpu.ones(1) if j in (2, 5) else cpu.zeros(1)

    block(0, [1.0, 0.0])
    for start in (16, 32, 48, 136):
        block(start, [1.0])
    for start in (64, 82, 100, 118):
        params[start] = cpu.ones(1, 1, 2, 2)
        params[start + 1] = cpu.zeros(1)
        block(start + 2, [1.0, 0.5])
    params[152] = cpu.ones(1, 1, 1, 1)
    params[153] = cpu.zeros(1)
    assert len(params) == 136
    monkeypatch.setattr(net, "_tensor", lambda _, index: params.pop(index))
    image = cpu.arange(32 * 48, dtype=cpu.float32).reshape(1, 1, 32, 48) / 2048
    inputs = cpu.cat((image, cpu.ones_like(image)), dim=1)
    with runtime._torch_cpu_execution(cpu):
        actual = net.forward(DATA, inputs, lambda: None)
    assert not params
    # Strictly increasing ramp. Each pooled sample is the bottom right corner.
    y = image[:, :, 15::16, 15::16]
    for step in (8, 4, 2, 1):
        skip = image[:, :, step - 1 :: step, step - 1 :: step]
        y = skip + 0.5 * y.repeat_interleave(2, 2).repeat_interleave(2, 3)
    cpu.testing.assert_close(actual, y.sigmoid(), rtol=0, atol=0)
