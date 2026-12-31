"""No downloads or optional runtime needed for admission, geometry or decoding."""

import hashlib
import io
import itertools
from dataclasses import replace
from zipfile import ZIP_DEFLATED, ZipFile

import numpy as np
import pytest

from loci_engine import spotiflow3d as sf
from loci_engine.quantitative import Geometry

SYNTH, FISH = sf.MODELS.values()


def _fields(shape=(16, 32, 64)):
    image = np.arange(np.prod(shape), dtype=np.uint16).reshape(shape)
    heat = np.zeros(tuple(s // 2 for s in shape), dtype=np.float32)
    flow = np.zeros((*heat.shape, 4), dtype=np.float32)
    flow[..., 0] = 1
    return image, heat, flow


def test_pinned_profiles():
    assert tuple(sf.MODELS) == ("spotiflow-synth-3d", "spotiflow-smfish-3d")
    assert (SYNTH.bytes, FISH.bytes) == (263107693, 263106200)
    assert [SYNTH.threshold, FISH.threshold] == [0.3, 0.4]
    assert SYNTH.reference_spacing_um == (0.2,) * 3
    assert FISH.reference_spacing_um == (0.48, 0.13, 0.13)
    assert {SYNTH.artifact_id, FISH.artifact_id} == {"synth_3d", "smfish_3d"}
    for model in sf.MODELS.values():
        assert sf.MODELS[model.profile_id] is model
        assert model.terms == "BSD-3-Clause"
        assert model.rdf_url == "https://github.com/weigertlab/spotiflow-models/releases/tag/0.6.0"
        assert (
            model.url == model.rdf_url.replace("/tag/", "/download/") + f"/{model.artifact_id}.zip"
        )
        assert model.version == "0.6.0"
        assert "No resampling" in model.processing
        assert len(bytes.fromhex(model.sha256)) == len(bytes.fromhex(model.best_sha256)) == 32


@pytest.mark.parametrize(
    "shape",
    [
        (15, 16, 64),
        (1, 64, 64),
        (16, 64),
        (3, 32, 32, 1),
        (129, 32, 32),
        (32, 32, 257),
        (True, 32, 64),
        (8, 32.0, 64),
        (33, 224, 192),
    ],
)
def test_padded_resource_limits(shape):
    with pytest.raises(ValueError, match="Spotiflow"):
        sf.validate_shape(shape)


def test_score_origins_track_real_input_grid_on_all_padding_phases():
    assert sf.validate_shape((25, 256, 256)) == (32, 256, 256)
    for size in range(32, 97):
        t = sf.grid((size,) * 3)
        assert t["score_origin_zyx"] == [int(size % 4 in (2, 3))] * 3
        assert t["score_shape_zyx"] == [size // 2] * 3
        assert t["padded_shape_zyx"] == [((size + 31) // 32) * 32] * 3
        assert not t["resampled"]


def test_snapshot_normalization_reflects_preserving_dynamic_range():
    raw, _, _ = _fields((15, 35, 36))
    raw = raw.astype(">u2")[:, :, ::-1]
    saved = raw.copy()
    field = sf._normalize(sf._image(raw), sf.grid(raw.shape))
    assert field.dtype == np.float32 and field.shape == (32, 64, 64)
    low, high = np.percentile(raw.astype(np.float32), (1, 99.8)).astype(np.float32)
    expected = (raw.astype(np.float32) - low) / (high - low)
    assert field.min() < 0 and field.max() > 1
    np.testing.assert_array_equal(field, np.pad(expected, ((9, 8), (15, 14), (14, 14)), "reflect"))
    np.testing.assert_array_equal(saved, raw)
    raw.fill(124)
    assert not sf._normalize(raw, sf.grid(raw.shape)).any()
    raw[3, 5, 9] += 1
    with pytest.raises(ValueError, match="contrast"):
        sf._normalize(raw, sf.grid(raw.shape))


def test_input_and_archive_admission_precede_torch(monkeypatch):
    from loci_engine import instanseg_backend as runtime

    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: pytest.fail("ran"))
    image, _, _ = _fields()
    with pytest.raises(ValueError, match="Unknown"):
        sf.predict("spotiflow-general", b"", image)
    for bad in [np.ma.array(image), image.astype("int16"), image.astype("float64"), image[0]]:
        with pytest.raises(ValueError):
            sf.predict(FISH.profile_id, b"", bad)
    for value in (np.nan, np.inf, -np.inf, 2e30):
        raw = image.astype(np.float32)
        raw[1, 2, 3] = value
        with pytest.raises(ValueError, match="finite|magnitude"):
            sf.predict(FISH.profile_id, b"", raw)
    spec = replace(SYNTH, bytes=4, sha256=hashlib.sha256(b"good").hexdigest())
    monkeypatch.setattr(sf, "MODELS", {spec.profile_id: spec})
    for wrong in (b"bad", b"nope", bytearray(b"good")):
        with pytest.raises(ValueError, match="checkpoint"):
            sf.predict(spec.profile_id, wrong, image)
    with pytest.raises(InterruptedError):
        sf.predict(spec.profile_id, b"", image, cancel_check=lambda: True)
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        sf.predict(spec.profile_id, b"good", image)
    # Cancellation inside the lock must release it before returning.
    flags = iter((False, False, True))
    with pytest.raises(InterruptedError):
        sf.predict(spec.profile_id, b"good", image, cancel_check=lambda: next(flags))
    assert not runtime._EXECUTION_LOCK.locked()


def test_strict_peaks_ties_empty_and_cap(monkeypatch):
    image, heat, flow = _fields()
    heat.fill(0.8)
    assert sf._decode(FISH, image, heat, flow) == []
    heat.fill(0)
    heat[0, 0, 0] = FISH.threshold
    heat[3, 4, 5] = heat[3, 5, 6] = 0.75
    heat[2, 3, 4] = 0.625
    heat[7, 15, 31] = 0.875
    rows = sf._decode(FISH, image, heat, flow)
    assert [r["label"] for r in rows] == [1, 2, 3]
    assert [(r["z"], r["y"], r["x"]) for r in rows] == [(14, 30, 62), (6, 8, 10), (6, 10, 12)]
    assert len(sf._decode(SYNTH, image, heat, flow)) == 4
    monkeypatch.setattr(sf, "MAX_POINTS", 2)
    with pytest.raises(ValueError, match="Too many"):
        sf._decode(FISH, image, heat, flow)


def test_wzyx_offsets_follow_both_padding_operations_and_nearest_ties():
    image, heat, flow = _fields((15, 34, 64))
    heat[3, 8, 6] = 0.75
    # A unit stereographic vector with inverse ZYX (1/4, -1/2, 1/8).
    v = np.asarray([0.25, -0.5, 0.125])
    d = np.dot(v, v)
    flow[3, 8, 6] = np.r_[1 - d, 2 * v] / (1 + d)
    (r,) = sf._decode(FISH, image, heat, flow)
    np.testing.assert_allclose([r["z"], r["y"], r["x"]], [7.5, 16, 12.25], atol=1e-6)
    assert (r["z_index"], r["y_px"], r["x_px"]) == (8, 16, 12)
    assert r["raw"] == image[8, 16, 12]
    # No clipping into the last acquired voxel or reflecting an outside point.
    flow[3, 8, 6] = (1, 0, 0, 0)
    heat.fill(0)
    heat[0, 0, 0] = heat[-1, -1, -1] = 0.625
    flow[0, 0, 0] = (0, 0, 0, -1)
    flow[-1, -1, -1] = (0, 0, 1, 0)
    assert sf._decode(FISH, image, heat, flow) == []


def test_corrupt_fields_and_undefined_inverse_stop():
    image, heat, flow = _fields()
    heat[3, 4, 5] = 0.75
    for bad in [heat[:-1], heat.astype(np.float64), heat + 1, heat - 1, heat * np.nan]:
        with pytest.raises(ValueError, match="field"):
            sf._decode(FISH, image, bad, flow)
    for bad in [flow[..., :3], flow * np.nan, flow * 1.01]:
        with pytest.raises(ValueError, match="field"):
            sf._decode(FISH, image, heat, bad)
    flow[3, 4, 5] = 0
    with pytest.raises(ValueError, match="direction"):
        sf._decode(FISH, image, heat, flow)
    flow[3, 4, 5] = (-1, 0, 0, 0)
    with pytest.raises(ValueError, match="Undefined"):
        sf._decode(FISH, image, heat, flow)


def test_fractional_registration_and_raw_readback(monkeypatch):
    image, heat, flow = _fields()
    heat[3, 4, 5] = 0.75
    flow[3, 4, 5] = (0.6, 0.48, -0.64, 0)
    monkeypatch.setattr(sf, "_fields", lambda *_: (heat, flow))
    points = sf.predict(SYNTH.profile_id, b"", image)
    with pytest.raises(InterruptedError):
        sf.predict(SYNTH.profile_id, b"", image, cancel_check=iter((False, True)).__next__)
    selection = dict(level=0, z=11, z_stop=27, y=17, x=21, t=3, c=7, height=32, width=64)
    geometry = Geometry.diagonal((0.4, 0.1, 0.2), "um").cropped((11, 17, 21))
    preflight = sf.registration(
        FISH.profile_id, selection, Geometry.diagonal((400, 100, 200), "nm")
    )
    assert preflight["spacing_zyx_um"] == [0.4, 0.1, 0.2]
    assert preflight["reference_spacing_zyx_um"] == [0.48, 0.13, 0.13]
    assert preflight["threshold"] == 0.4 and not preflight["resampled"]
    (row,) = sf.registered_rows(points, image, selection, geometry)
    np.testing.assert_allclose([row["z"], row["y"], row["x"]], [17.6, 24.2, 31])
    np.testing.assert_allclose(row["world_xyz"], [6.2, 2.42, 7.04])
    assert (row["z_index"], row["y_px"], row["x_px"]) == (18, 24, 31)
    assert row["raw"] == image[7, 7, 10] and row["response"] == row["probability"] == 0.75
    assert points[0]["z_index"] == 7
    for bad in ({"level": 1}, {"x": False}, {"height": 31}, {"z_stop": 28}):
        with pytest.raises(ValueError, match="stack"):
            sf.registered_rows(points, image, selection | bad, geometry)
    with pytest.raises(ValueError, match="calibrated"):
        sf.registered_rows([], image, selection, Geometry.diagonal((1, 1, 1)))
    for bad in ({"raw": 0}, {"z": np.nan}, {"z_index": 1}, {"label": True}, {"probability": 2.0}):
        with pytest.raises(ValueError, match="point"):
            sf.registered_rows([points[0] | bad], image, selection, geometry)


def test_numeric_storage_only_and_inner_pin(monkeypatch):
    pytest.importorskip("torch")
    from loci_engine import spotiflow3d_network as graph

    out = io.BytesIO()
    tensor = np.array([6.5, -3], dtype="<f4")
    with ZipFile(out, "w") as archive:
        archive.writestr("best/data.pkl", b"never read")
        archive.writestr("best/data/1", tensor.tobytes())
        archive.writestr("best/data/2", np.array([np.inf], dtype="<f4").tobytes())
        archive.writestr("best/data/3", tensor.tobytes(), compress_type=ZIP_DEFLATED)
    with ZipFile(out) as archive:
        np.testing.assert_array_equal(graph._tensor(archive, 1, 2).numpy(), tensor)
        for index, n in [(1, 3), (2, 1), (3, 2)]:
            with pytest.raises(ValueError, match="tensor"):
                graph._tensor(archive, index, n)
    encoded = io.BytesIO()
    with ZipFile(encoded, "w") as archive:
        archive.writestr("synth_3d/best.pt", out.getvalue())
    with pytest.raises(ValueError, match="size"):
        graph._best(SYNTH, encoded.getvalue(), lambda: None)
    monkeypatch.setattr(graph, "_BEST_BYTES", len(out.getvalue()))
    with pytest.raises(ValueError, match="digest"):
        graph._best(SYNTH, encoded.getvalue(), lambda: None)


def test_slab_convolutions_preserve_faces_boundaries_and_cancellation(monkeypatch):
    torch = pytest.importorskip("torch")
    from loci_engine import spotiflow3d_network as graph
    from loci_engine.instanseg_backend import _torch_cpu_execution

    with _torch_cpu_execution(torch):
        rng = torch.Generator().manual_seed(895)
        data = torch.randn(1, 3, 9, 11, 15, generator=rng)
        kernel = torch.randn(4, 3, 3, 3, 3, generator=rng)
        bias = torch.randn(4, generator=rng)
        expected = torch.nn.functional.conv3d(data, kernel, bias, padding=1)
        for step in (1, 2, 4, 9):
            monkeypatch.setattr(graph, "_IM2COL_BYTES", 3 * 11 * 15 * 27 * 4 * step)
            checks = itertools.count()
            result = graph._conv(data, kernel, bias, checks.__next__)
            torch.testing.assert_close(result, expected, atol=1e-5, rtol=1e-5)
            assert next(checks) == (9 + step - 1) // step
        monkeypatch.setattr(graph, "_IM2COL_BYTES", 1)
        with pytest.raises(ValueError, match="budget"):
            graph._conv(data, kernel, bias, lambda: None)
