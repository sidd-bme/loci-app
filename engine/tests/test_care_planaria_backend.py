"""Checks of the CARE demo's input identity and bounded worker output contract."""

import hashlib
import json
from contextlib import nullcontext
from zipfile import ZipFile

import numpy as np
import pytest

from loci_engine import care_planaria_backend as backend
from loci_engine import care_planaria_spec as spec
from loci_engine.quantitative import Geometry


def sample(monkeypatch):
    volume = np.full(spec.SHAPE_ZYX, 502, dtype=np.uint16)
    values = volume.ravel()
    values[:200] = 319
    values[200:9000] = 431
    values[-550:] = 832
    values[-1] = 1660
    monkeypatch.setattr(spec, "RAW_SHA256", hashlib.sha256(values.tobytes()).hexdigest())
    return volume


def test_exact_demo_snapshot_and_fiji_lower_clamp(monkeypatch):
    volume = sample(monkeypatch)
    snapshot = spec.require_demo_volume(volume)
    assert not snapshot.flags.writeable
    assert snapshot.dtype.str == "<u2"
    assert np.array_equal(snapshot, volume)
    normalized = spec.normalize_demo(snapshot)
    assert normalized.dtype == np.float32
    assert normalized.flat[0] == 0
    assert normalized.flat[-1] > 1
    assert normalized.flat[-2] == 1
    assert normalized.flat[9000] == np.float32(71) * (np.float32(1) / np.float32(401))
    assert np.array_equal(volume, snapshot)
    volume[0, 0, 0] += 1
    assert snapshot[0, 0, 0] == 319
    for invalid in [volume, snapshot[:, :, :32], snapshot.astype(np.float32), None]:
        with pytest.raises(ValueError, match="demonstration crop"):
            spec.require_demo_volume(invalid)


def test_archive_selection_verifies_size_hash_and_members(tmp_path, monkeypatch):
    candidate = tmp_path / "weights.zip"
    member = b"pinned bytes"
    with ZipFile(candidate, "w") as archive:
        archive.writestr("saved_model.pb", member)
    archive_bytes = candidate.read_bytes()
    monkeypatch.setattr(spec, "ARCHIVE_SIZE", len(archive_bytes))
    monkeypatch.setattr(spec, "ARCHIVE_SHA256", hashlib.sha256(archive_bytes).hexdigest())
    monkeypatch.setattr(
        spec, "MODEL_FILES", {"saved_model.pb": (len(member), hashlib.sha256(member).hexdigest())}
    )
    assert backend.verified_archive(candidate) == archive_bytes
    work = tmp_path / "work"
    backend._materialize_model(archive_bytes, work)
    assert (work / "model/saved_model.pb").read_bytes() == member
    monkeypatch.setitem(spec.MODEL_FILES, "saved_model.pb", (len(member), "0" * 64))
    with pytest.raises(ValueError, match="member identity"):
        backend._materialize_model(archive_bytes, tmp_path / "invalid")
    symlink = tmp_path / "linked.zip"
    from local_links import file_link

    file_link(symlink, candidate)
    with pytest.raises(ValueError, match="exact local"):
        backend.verified_archive(symlink)
    candidate.write_bytes(b"!" * len(archive_bytes))
    with pytest.raises(ValueError, match="pinned SHA-256"):
        backend.verified_archive(candidate)


def test_decode_rejects_nonfinite_and_nonpositive_scale():
    values = np.ones((*spec.SHAPE_ZYX, 2), dtype="<f4")
    values[0, 0, 0, 0] = -0.5
    location, scale = backend._decode_output(values.tobytes())
    assert not location.flags.writeable and not scale.flags.writeable
    assert location[0, 0, 0] == np.float32(-0.5)
    assert scale[0, 0, 0] == np.float32(1)
    values[0, 0, 0, 1] = 0
    with pytest.raises(ValueError, match="Laplace scale"):
        backend._decode_output(values.tobytes())
    values[0, 0, 0, 1] = 1
    values[0, 0, 0, 0] = np.nan
    with pytest.raises(ValueError, match="location"):
        backend._decode_output(values.tobytes())


def test_receipt_separates_source_grid_and_normalized_outputs(monkeypatch, tmp_path):
    volume = sample(monkeypatch)
    raw_before = volume.tobytes()
    monkeypatch.setattr(backend, "_native_lifetime", lambda: nullcontext(lambda: None))
    monkeypatch.setattr(backend, "verified_archive", lambda _path: b"selected archive")
    monkeypatch.setattr(backend, "_materialize_model", lambda _archive, _work: None)
    monkeypatch.setattr(
        backend,
        "validate_runtime_with_identity",
        lambda runtime, _poll: ("python", runtime, "base"),
    )

    def predict(python, runtime, working, check, shape):
        assert shape == spec.SHAPE_ZYX
        assert python == "python" and runtime == tmp_path
        check()
        normalized = np.fromfile(working / "input.f32", dtype="<f4").reshape(spec.SHAPE_ZYX)
        assert normalized.max() > 1
        values = np.stack((normalized, np.full_like(normalized, 0.25)), axis=-1)
        values.tofile(working / "output.f32")

    monkeypatch.setattr(backend, "_execute", predict)
    result = backend.run_care_planaria(volume, tmp_path / "model.zip", tmp_path)
    assert volume.tobytes() == raw_before
    assert result.receipt["sample"]["calibration"] is None
    assert result.receipt["sample"]["publisher_crop_zyx_half_open"] == [
        [8, 32],
        [464, 560],
        [464, 560],
    ]
    assert result.receipt["sample"]["resampled"] is False
    assert result.receipt["measured"]["dtype"] == "<u2"
    assert result.receipt["restoration"]["dtype"] == "<f4"
    assert not result.receipt["restoration"]["valid_for_measured_intensity"]
    assert result.scale[0, 0, 0] == np.float32(0.25)
    assert result.location.shape == result.scale.shape == spec.SHAPE_ZYX
    assert (
        result.receipt["restoration"]["location_zyx_sha256"]
        == hashlib.sha256(result.location.tobytes()).hexdigest()
    )
    assert str(tmp_path) not in str(result.receipt)


def test_runtime_cancellation_remains_cancellation(monkeypatch, tmp_path):
    volume = sample(monkeypatch)
    monkeypatch.setattr(backend, "_native_lifetime", lambda: nullcontext(lambda: None))
    monkeypatch.setattr(backend, "verified_archive", lambda _path: b"selected archive")
    calls = iter([False, True])

    def verify(_runtime, check):
        check()
        pytest.fail("Runtime verification continued after cancellation")

    monkeypatch.setattr(backend, "validate_runtime_with_identity", verify)
    with pytest.raises(InterruptedError, match="CARE demonstration cancelled"):
        backend.run_care_planaria(
            volume, tmp_path / "model.zip", tmp_path, cancel_check=lambda: next(calls)
        )


@pytest.mark.parametrize(
    "geometry",
    [
        None,
        Geometry("ZYX", ((0, -2, 0, 19), (1, 0, 0, -5), (0, 0, 3, 7), (0, 0, 0, 1)), "um", "RAS"),
    ],
)
def test_region_preserves_raw_values_origin_and_both_output_channels(
    monkeypatch, tmp_path, geometry
):
    full = np.arange(16 * 32 * 64, dtype=np.uint16).reshape(16, 32, 64).astype(">u2")
    origin = (5, 12, 29)
    view = full[5:13, 12:28, 29:53]
    measured = view.astype("<u2").tobytes()
    assert not view.flags.c_contiguous and view.shape == (8, 16, 24)
    ordered = np.sort(view.ravel())
    # Rounded Fiji ranks on 3,072 ordered detector values.
    low, high = ordered[[92, 3065]].astype(np.float32)
    expected = np.maximum(0, (view.astype(np.float32) - low) * (np.float32(1) / (high - low)))

    def predict(_python, _site, work, check, shape):
        check()
        assert shape == view.shape
        assert (work / "input.f32").read_bytes() == expected.tobytes()
        channels = np.stack((expected - 0.5, expected + 0.25), axis=-1)
        channels.tofile(work / "output.f32")

    monkeypatch.setattr(backend, "_native_lifetime", lambda: nullcontext(lambda: None))
    monkeypatch.setattr(backend, "verified_archive", lambda _archive: b"model")
    monkeypatch.setattr(
        backend, "validate_runtime_with_identity", lambda _dir, _check: ("python", "site", "base")
    )
    monkeypatch.setattr(backend, "_materialize_model", lambda *_: None)
    monkeypatch.setattr(backend, "_execute", predict)
    result = backend.run_care_planaria_region(
        view,
        tmp_path / "model.zip",
        tmp_path,
        source_shape_zyx=full.shape,
        origin_zyx=origin,
        source_geometry=geometry,
    )
    receipt = json.loads(json.dumps(result.receipt, allow_nan=False))
    assert receipt["schema"] == "loci.care-planaria-region/v1"
    layout = receipt["sample"]
    assert layout["crop_zyx_half_open"] == [[5, 13], [12, 28], [29, 53]]
    assert layout["source_shape_zyx"] == list(full.shape) and layout["shape_zyx"] == [8, 16, 24]
    assert layout["axes"] == "ZYX" and layout["resampled"] is False
    world = Geometry(**layout["output_geometry"])
    if geometry is None:
        assert world.unit == "pixel" and world.frame == "image"
        np.testing.assert_array_equal(world.world([[0, 0, 0]]), [[29, 12, 5]])
    else:
        assert world.unit == "um" and world.frame == "RAS"
        np.testing.assert_array_equal(
            world.world([[0, 0, 0], [7, 15, 23]]), geometry.world([origin, [12, 27, 52]])
        )
    assert receipt["measured"]["voxels_sha256"] == hashlib.sha256(measured).hexdigest()
    assert receipt["preprocessing"]["window_detector_values"] == [low, high]
    assert receipt["restoration"]["valid_for_measured_intensity"] is False
    assert receipt["restoration"]["scale_unit"] == receipt["restoration"]["unit"]
    assert "crop only" in receipt["restoration"]["boundary_context"]
    for name, values, wanted in (
        ("location", result.location, expected - 0.5),
        ("scale", result.scale, expected + 0.25),
    ):
        assert not values.flags.writeable and values.dtype == np.dtype("<f4")
        assert values.tobytes() == wanted.tobytes()
        assert (
            receipt["restoration"][name + "_zyx_sha256"]
            == hashlib.sha256(wanted.tobytes()).hexdigest()
        )
    assert measured == view.astype("<u2").tobytes()


def test_flat_percentile_window_keeps_sparse_signal_and_lower_clamp():
    raw = np.full((8, 16, 24), 600, dtype=np.uint16)
    raw.flat[[0, -1]] = [25, 1020]
    normalized, window = spec.normalize_region(spec.require_volume(raw))
    assert window == (600, 600)
    assert normalized[-1, -1, -1] == 420
    assert np.count_nonzero(normalized) == 1


@pytest.mark.parametrize(
    "shape", [(7, 16, 24), (8, 16, 17), (8, 136, 16), (64, 64, 64), (8, 16), (8, 16, 24, 1)]
)
def test_rejects_non_native_or_over_budget_shapes(shape):
    with pytest.raises(ValueError, match="multiples of 8"):
        spec.require_volume(np.zeros(shape, dtype=np.uint16))


@pytest.mark.parametrize(
    "value", [np.ones((8, 8, 8)), np.ma.array(np.ones((8, 8, 8), dtype="u2"), mask=True)]
)
def test_rejects_non_raw_values(value):
    with pytest.raises(ValueError, match="scalar uint16"):
        spec.require_volume(value)


@pytest.mark.parametrize(
    ("source", "origin", "geometry"),
    [
        ((8, 8, 8), (0, 0, 1), None),
        ((8, 8, 8), (0, 0, -1), None),
        ((True, 8, 8), (0, 0, 0), None),
        ((8, 8, 8), (0, 0.0, 0), None),
        ((8, 8, 8), (0, 0, 0), Geometry.diagonal((1, 1), "pixel")),
    ],
)
def test_invalid_registration_fails_before_model_access(monkeypatch, source, origin, geometry):
    monkeypatch.setattr(backend, "_native_lifetime", lambda: nullcontext(lambda: None))
    monkeypatch.setattr(
        backend, "verified_archive", lambda *_: pytest.fail("unexpected model access")
    )
    with pytest.raises(ValueError):
        backend.run_care_planaria_region(
            np.zeros((8, 8, 8), "u2"),
            None,
            None,
            source_shape_zyx=source,
            origin_zyx=origin,
            source_geometry=geometry,
        )
