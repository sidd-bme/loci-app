import hashlib
import io
import math
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace
from itertools import product
from zipfile import ZipFile

import numpy as np
import pytest

from loci_engine import zoo_restore as restore
from loci_engine import zoo_restore_graph as graph

SEM = "n2v-sem-torch"
SEM2 = "n2v2-sem-torch"


def test_data_only_profiles_and_fixed_transforms():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys\nfrom loci_engine.zoo_restore import RESTORERS\n"
            "assert not {'torch','torchvision','careamics'} & sys.modules.keys()",
        ],
        check=True,
    )
    profiles = restore.RESTORERS
    assert len(profiles) == len({m.sha256 for m in profiles.values()}) == 5
    assert profiles[SEM].input_sha256 == profiles[SEM2].input_sha256
    for key, m in profiles.items():
        assert m.profile_id == key and m.terms == "BSD-3-Clause" and m.version == "0.3.2"
        assert m.url.endswith(f"/{m.artifact_id}/files/weights.pth?version=v1")
        assert m.domain and m.constraints and m.processing and m.citations
        with pytest.raises(FrozenInstanceError):
            m.sha256 = "0" * 64
        with pytest.raises(TypeError):
            profiles[key] = m
        layout = dict(graph._layout(m.n2v2))
        assert len(layout) == 72
        count = sum(math.prod(s) for k, s in layout.items() if k.endswith((".weight", ".bias")))
        assert count == (324_513 if m.n2v2 else 333_729)
        x = np.array([-2.0, 0.0, 1.0, 65_535.0], np.float32)
        raw = restore._transform(x, m.input_mean, m.input_std)
        np.testing.assert_array_equal(
            raw, ((x.astype(float) - m.input_mean) / (m.input_std + 1e-6)).astype("f4")
        )
        np.testing.assert_allclose(
            restore._transform(raw, m.output_mean, m.output_std), x, atol=0.005, rtol=0
        )


@pytest.mark.parametrize(
    ("shape", "dtype"),
    [
        ((1, 256, 256), np.float32),
        ((256, 256, 3), np.uint8),
        ((256, 256), np.complex64),
        ((256, 256), np.float64),
        ((256, 256), np.int16),
        ((256, 256), np.bool_),
        ((256, 256), object),
        ((63, 256), np.uint8),
        ((4097, 256), np.uint8),
        ((2049, 4096), np.uint16),
    ],
)
def test_shape_dtype_and_field_limits_before_snapshot(shape, dtype):
    source = np.broadcast_to(np.zeros((), dtype=dtype), shape)
    with pytest.raises(ValueError, match="YX|pixels"):
        restore.predict_field(SEM, b"", source)


def test_invalid_inputs_fail_before_weights():
    source = np.zeros((256, 256), dtype=np.float32)
    with pytest.raises(ValueError, match="published YX"):
        restore.predict(SEM, b"", source[:, :-1])
    with pytest.raises(ValueError, match="supported"):
        restore.predict("n2v2-sem", b"", source)
    with pytest.raises(ValueError, match="YX"):
        restore.predict(SEM, b"", np.ma.array(source, mask=True))
    for bad in ((0, 0, 0, 1), (0, 0, 1, 257), (False, 0, 1, 1), (-1, 0, 1, 1), [1, 2]):
        with pytest.raises(ValueError, match="crop"):
            restore.predict_field(SEM, b"", source, crop_yx=bad)
    for value in (np.nan, np.inf, -np.inf):
        source[-1, -1] = value
        with pytest.raises(ValueError, match="finite"):
            restore.predict_field(SEM, b"", source, crop_yx=(0, 0, 8, 8))
    with pytest.raises(InterruptedError):
        restore.predict(SEM, b"", source, cancel_check=lambda: True)


def test_digest_before_archive_and_no_links(tmp_path, monkeypatch):
    def never_open(*args, **kwargs):
        pytest.fail("Unverified bytes reached the archive reader")

    monkeypatch.setattr(graph, "ZipFile", never_open)
    model = restore.RESTORERS[SEM]
    source = np.zeros(model.shape_yx, np.uint16)
    path = tmp_path / "model.pth"
    for data in (b"", b"x" * model.bytes, b"x" * (model.bytes + 1)):
        path.write_bytes(data)
        for value in (data, path):
            with pytest.raises(ValueError, match="size|exact published|SHA-256"):
                restore.predict(SEM, value, source)
    with pytest.raises(ValueError, match="immutable"):
        restore.predict(SEM, bytearray(model.bytes), source)
    path.write_bytes(bytes(model.bytes))
    link = tmp_path / "link"
    link.symlink_to(path)
    parent = tmp_path / "nested"
    parent.symlink_to(tmp_path, target_is_directory=True)
    for bad in (link, parent / path.name, tmp_path / ".." / tmp_path.name / path.name):
        with pytest.raises(ValueError, match="regular|link|traversal|directory"):
            restore.predict(SEM, bad, source)


@pytest.mark.parametrize("defect", [None, "layout", "size", "nan", "variance", "count"])
def test_raw_storage_contract(monkeypatch, defect):
    # Test-only identity. No publisher archive and no pickle interpreter are needed.
    index = b"opaque"
    monkeypatch.setattr(graph, "_N2V_INDEX", hashlib.sha256(index).hexdigest())
    stream = io.BytesIO()
    with ZipFile(stream, "w") as archive:
        for key in graph._HEADER:
            value = b"little" if key.endswith("byteorder") else index
            archive.writestr(key, value)
        for i, (key, shape) in enumerate(graph._layout(False)):
            values = np.zeros(shape, dtype="<f4" if shape else "<i8")
            if defect == "nan" and i == 0:
                values.flat[0] = np.nan
            if (defect == "variance" and key.endswith("running_var")) or (
                defect == "count" and not shape
            ):
                values.flat[0] = -1
            data = values.tobytes()
            archive.writestr(
                f"weights/data/{i}", data[:-1] if defect == "size" and i == 0 else data
            )
        if defect == "layout":
            archive.writestr("unreviewed", b"")
    data = stream.getvalue()
    pin = replace(restore.RESTORERS[SEM], sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
    if defect is None:
        state = graph.read_state(pin, data)
        assert len(state) == 72
        assert state["decoder.decoder_blocks.3.conv1.weight"].shape == (32, 64, 3, 3)
    else:
        with pytest.raises(ValueError, match="layout|size|values"):
            graph.read_state(pin, data)


def test_receptive_field_and_window_coverage():
    # Reverse the two upsamplers, five double convolutions and two pools.
    for blur in (0, 1):
        extents = []
        for phase in range(4):
            low = high = phase
            for _ in range(2):
                low, high = (low - 3) // 2, (high + 3) // 2
            low, high = low - 2, high + 2
            for _ in range(2):
                low, high = 2 * low - 2 - blur, 2 * high + 3 + blur
            extents.append((phase - low, high - phase))
        assert extents == [
            (a + 3 * blur, b + 3 * blur) for a, b in ((26, 25), (23, 24), (24, 23), (25, 26))
        ]
    for size in (64, 128, 256, 260, 384, 388, 1024, 4096):
        for start, end in ((0, size), (1, size - 9), (size - 1, size)):
            result = np.zeros(end - start, dtype=int)
            for src, keep, out in restore._windows(size, start, end):
                assert src.start % 4 == src.stop % 4 == 0
                assert src.stop - src.start <= 256
                assert src.start == 0 or keep.start >= 29
                assert src.stop == size or src.stop - src.start - keep.stop >= 29
                np.testing.assert_array_equal(
                    np.arange(size)[src][keep], np.arange(start, end)[out]
                )
                result[out] += 1
            np.testing.assert_array_equal(result, 1)


@pytest.mark.parametrize("error", ["dtype", "shape", "nan", "cancel", "runtime"])
def test_reject_bad_outputs_and_restore_worker(monkeypatch, error):
    torch = pytest.importorskip("torch")
    calls = []

    def run(runtime, state, tile, *, n2v2):
        assert not runtime.is_grad_enabled() and runtime.get_num_threads() == 1
        assert tile.device.type == "cpu" and n2v2
        calls.append(1)
        if error == "dtype":
            return tile.double()
        if error == "shape":
            return tile[..., :-1]
        if error == "nan":
            return torch.full_like(tile, torch.nan)
        return tile

    monkeypatch.setattr(graph, "read_state", lambda *args: {})
    monkeypatch.setattr(graph, "forward", run)
    if error == "runtime":
        monkeypatch.setattr(restore, "TORCH_GIT", "different")
    old = torch.get_num_threads()
    failure = InterruptedError if error == "cancel" else ValueError
    with pytest.raises(failure, match="prediction|cancelled|runtime"):
        restore.predict_field(
            SEM2,
            b"",
            np.zeros((319, 264), np.float32),
            cancel_check=lambda: error == "cancel" and bool(calls),
        )
    assert torch.get_num_threads() == old and not restore._LOCK.locked()
    assert len(calls) == (0 if error == "runtime" else 1)


@pytest.mark.parametrize("key", [SEM, SEM2])
def test_tiled_native_grid_against_direct_cpu_graph(monkeypatch, key):
    torch = pytest.importorskip("torch")
    model = restore.RESTORERS[key]
    # Seeded numerical fixture, with active paths through all depths and both pool designs.
    rng = np.random.default_rng(29)
    arrays = {}
    for name, shape in graph._layout(model.n2v2):
        a = np.zeros(shape, dtype=np.float32 if shape else np.int64)
        if len(shape) == 4:
            a[:] = rng.normal(0, (1.5 / math.prod(shape[1:])) ** 0.5, shape)
        elif name.endswith(("weight", "running_var")):
            a.fill(1)
        arrays[name] = a
    monkeypatch.setattr(graph, "read_state", lambda *args: arrays)
    image = rng.integers(10000, 58000, (83, 271), np.uint16)[:, ::-1]
    before = image.copy()
    normalized = ((image.astype(float) - model.input_mean) / (model.input_std + 1e-6)).astype("f4")
    batch = torch.from_numpy(np.pad(normalized, ((0, 1), (0, 1)), "reflect"))[None, None]
    old = torch.get_num_threads()
    try:
        torch.set_num_threads(1)
        with torch.inference_mode():
            net = {k: torch.from_numpy(v) for k, v in arrays.items()}
            full = graph.forward(torch, net, batch, n2v2=model.n2v2)[0, 0, :83, :271].numpy()
    finally:
        torch.set_num_threads(old)
    expected = ((full.astype(float) - model.output_mean) / (model.output_std + 1e-6)).astype("f4")
    actual = restore.predict_field(key, b"", image)
    assert actual.shape == image.shape and actual.dtype == np.float32 and np.ptp(actual) > 0
    np.testing.assert_allclose(actual, expected, atol=0.05, rtol=0)
    for y, x in product((0, 37), (0, 181, 270)):
        crop = restore.predict_field(key, b"", image, crop_yx=(y, x, 83, 271))
        np.testing.assert_array_equal(crop, actual[y:, x:])
    np.testing.assert_array_equal(image, before)
