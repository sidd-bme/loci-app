"""PlantSeg grid, gate, native convolution and compartment partition contracts."""

import copy

import numpy as np
import pytest

from loci_engine import plantseg_multicut as decoder
from loci_engine import plantseg_ovules as ovules


def test_reference_grid_and_patch_bounds():
    plan = ovules.preflight((64, 112, 112), np.uint8, [0.235, 0.15, 0.15])
    assert plan["model_shape_zyx"] == [64, 224, 224]
    assert plan["patch_starts"] == [[0, 20, 32], [0, 96], [0, 96]]
    plan = ovules.preflight((32, 128, 128), np.uint16, [0.235, 0.075, 0.075])
    assert plan["patch_starts"] == [[0], [0], [0]] and plan["xy_upsample_factor"] == 1


@pytest.mark.parametrize(
    ("shape", "dtype", "spacing"),
    [
        ((64, 112, 112), np.uint8, None),
        ((64, 112, 112), np.uint8, (1, 1, 1)),
        ((64, 112, 112), np.uint8, (0.15, 0.15, 0.235)),
        ((64, 112, 112), np.uint8, (True, 0.15, 0.15)),
        ((64, 112, 112), np.float64, ovules.DS2_SPACING),
        ((63, 112, 114), np.uint8, ovules.DS2_SPACING),
        ((31, 112, 113), np.uint8, ovules.DS2_SPACING),
        ((1, 64, 112, 112), np.uint8, ovules.DS2_SPACING),
    ],
)
def test_refuse_unknown_or_unsupported_physical_grid(shape, dtype, spacing):
    with pytest.raises(ValueError):
        ovules.preflight(shape, dtype, spacing)


def test_inference_requires_explicit_pinned_checkpoint_and_supports_precancel():
    raw = np.zeros((32, 64, 64), np.uint16)
    with pytest.raises(ValueError, match="Zenodo"):
        ovules.predict_plantseg_boundaries(
            raw, spacing_zyx_um=ovules.DS2_SPACING, checkpoint=b"invalid"
        )
    with pytest.raises(InterruptedError):
        ovules.predict_plantseg_boundaries(
            raw, spacing_zyx_um=ovules.DS2_SPACING, checkpoint=b"", cancel_check=lambda: True
        )


def test_slab_convolution_matches_full_cpu_operation_including_ends(monkeypatch):
    torch = pytest.importorskip("torch", exc_type=ModuleNotFoundError)

    from loci_engine import plantseg_network

    with torch.random.fork_rng(devices=[]), torch.inference_mode():
        torch.manual_seed(8)
        x = torch.randn(1, 3, 7, 16, 17)
        block = plantseg_network.BoundedConv3d(3, 4, 3, padding=1, bias=False)
        plain = torch.nn.Conv3d(3, 4, 3, padding=1, bias=False)
        plain.load_state_dict(block.state_dict())
        expected = plain(x)
        for depth in (1, 2, 3, 7):
            monkeypatch.setattr(plantseg_network, "IM2COL_BYTES", 3 * 16 * 17 * 27 * 4 * depth)
            torch.testing.assert_close(block(x), expected, rtol=2e-6, atol=1e-6)


def stub_input():
    shape = (32, 64, 64)
    raw = np.arange(np.prod(shape), dtype=np.uint16).reshape(shape)
    boundary = np.full(shape, 0.5, dtype="<f4")
    receipt = {
        **ovules.BOUNDARY_IDENTITY,
        "runtime": {**ovules.CPU_RUNTIME, "python": "3.12.13", "torch_build_sha256": "1" * 64},
        "normalization": {"basis": ovules.NORMALIZATION, "mean": 1.0, "std": 2.0},
        "grid": ovules.preflight(shape, raw.dtype, ovules.DS2_SPACING),
        "raw_sha256": ovules.digest(raw),
        "boundary_sha256": ovules.digest(boundary),
    }
    return raw, ovules.BoundaryPrediction(boundary, receipt)


def test_crop_local_independent_original_intensities(monkeypatch):
    raw, pred = stub_input()
    partition = np.full(raw.shape, 45, dtype=np.uint32)
    partition[5:9, 9:14, 9:14] = 0
    partition[5:10, 25:35, 25:35] = 112
    monkeypatch.setattr(decoder, "decoder_status", lambda: {"ready": True, "installed": {}})
    monkeypatch.setattr(decoder, "_partition", lambda *args: partition)
    crop = ((6, 15), (10, 40), (10, 40))
    r = decoder.decode_plantseg_cells(pred, raw, spacing_zyx_um=ovules.DS2_SPACING, crop_zyx=crop)
    assert r.labels.shape == (9, 30, 30) and not r.labels.flags.writeable
    assert r.receipt["background_component"] == 45 and r.receipt["background_corners_of_eight"] == 8
    assert [row["label"] for row in r.measurements] == [45, 112]
    native = raw[6:15, 10:40, 10:40]
    for row in r.measurements:
        voxels = native[r.labels == row["label"]]
        assert row["voxel_count"] == voxels.size
        assert row["raw_sum"] == voxels.sum() and row["raw_mean"] == voxels.mean()
        assert row["volume_um3"] == pytest.approx(voxels.size * 0.235 * 0.15 * 0.15)


def test_missing_decoder_and_changed_inputs_fail_before_partition(monkeypatch):
    raw, pred = stub_input()
    kwargs = {"spacing_zyx_um": ovules.DS2_SPACING, "crop_zyx": ((0, 32), (0, 64), (0, 64))}
    monkeypatch.setattr(decoder, "decoder_status", lambda: {"ready": False})
    with pytest.raises(ValueError, match="unavailable"):
        decoder.decode_plantseg_cells(pred, raw, **kwargs)
    changed = copy.deepcopy(pred)
    changed.receipt["runtime"]["torch"] = "unverified"
    with pytest.raises(ValueError, match="runtime"):
        decoder.decode_plantseg_cells(changed, raw, **kwargs)
    for name in ("raw_sha256", "boundary_sha256"):
        altered = copy.deepcopy(pred)
        altered.receipt[name] = "a" * 64
        with pytest.raises(ValueError, match="disagree"):
            decoder.decode_plantseg_cells(altered, raw, **kwargs)
    with pytest.raises(ValueError, match="outside"):
        decoder.decode_plantseg_cells(
            pred, raw, spacing_zyx_um=ovules.DS2_SPACING, crop_zyx=((0, 40), (0, 64), (0, 64))
        )
    with pytest.raises(InterruptedError):
        decoder.decode_plantseg_cells(pred, raw, **kwargs, cancel_check=lambda: True)
