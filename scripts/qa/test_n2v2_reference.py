"""Local operator and evidence checks for the standalone N2V2 audit."""

import gzip
import hashlib
import io
import os
from pathlib import Path

import numpy as np
import pytest
from n2v2_reference import (
    ABS_TOLERANCE,
    MEAN,
    STD,
    array_forward,
    convolution,
    field,
    max_blur_pool,
    metrics,
    predict_with_context,
    read_inputs,
)


def test_same_convolution_preserves_tf_orientation_and_stripe_boundary():
    x = np.arange(11 * 5 * 2, dtype=np.float32).reshape(11, 5, 2)
    k = np.arange(18, dtype=np.float32).reshape(3, 3, 2, 1)
    expected = np.zeros((11, 5, 1), dtype=np.float32)
    for y in range(11):
        for i in range(5):
            expected[y, i] = 7
            for dy in range(3):
                for dx in range(3):
                    yy, xx = y + dy - 1, i + dx - 1
                    if 0 <= yy < 11 and 0 <= xx < 5:
                        expected[y, i] += x[yy, xx] @ k[dy, dx]
    np.testing.assert_array_equal(
        convolution(x, k, np.array([7], np.float32)), expected
    )


def test_max_blur_pool_trailing_edge_and_channel_separation():
    x = np.arange(-24, 0, dtype=np.float32).reshape(4, 6, 1)
    x = np.concatenate((x, -x), axis=2)
    k = np.zeros((3, 3, 2, 1), np.float32)
    k[0, 0, 0, 0] = 1
    k[2, 2, 1, 0] = 1
    out = max_blur_pool(x, k)
    np.testing.assert_array_equal(out[:, :, 0], [[-17, -15, -13], [-5, -3, -1]])
    np.testing.assert_array_equal(out[:, :, 1], [[10, 8, 0], [0, 0, 0]])


def test_unknown_checkpoint_and_invalid_comparison_fail_closed():
    with pytest.raises(ValueError, match="Unknown N2V2 checkpoint"):
        array_forward(b"unknown", np.zeros((256, 256), dtype=np.float32))
    with pytest.raises(ValueError, match="finite and aligned"):
        metrics(np.array([1]), np.array([np.nan]))
    residual = metrics(np.array([1, 4, 9]), np.array([2, 4, 5]))
    assert residual["signed_min"] == -1 and residual["signed_max"] == 4
    assert residual["mae"] == pytest.approx(5 / 3)
    assert residual["absolute_error_bins"]["0"] == 1


def test_full_field_against_recorded_official_wrapper():
    inputs = os.environ.get("LOCI_N2V2_PUBLIC_INPUTS")
    if not inputs:
        pytest.skip("Set LOCI_N2V2_PUBLIC_INPUTS to the exact public assets")
    files = read_inputs(Path(inputs))
    root = Path(__file__).resolve().parents[2]
    path = root / "docs/evidence/n2v2-sem/signed-residual.npy.gz"
    residual_bytes = gzip.decompress(path.read_bytes())
    assert hashlib.sha256(residual_bytes).hexdigest() == (
        "6424c9785459117b07e6b981b8c2a553636c3e3b8927b76e0f807f207a09c670"
    )
    residual = np.load(io.BytesIO(residual_bytes), allow_pickle=False)
    target = field(files, "outputs.npy")
    official = target.astype(np.float64) + residual
    sample = field(files, "inputs.npy")
    result = array_forward(files["weights_best.h5"], (sample - MEAN) / STD) * STD + MEAN
    np.testing.assert_allclose(result, official, rtol=0, atol=ABS_TOLERANCE)
    report = metrics(official, target)
    assert report["n"] == 65536
    assert report["absolute_error_bins"]["0.05"] == 3
    assert report["abs_quantiles"]["100"] == 10562.46484375


@pytest.mark.parametrize("before_yx", [(0, 0), (0, 1)])
def test_context_tiles_preserve_pooling_phase_and_real_neighbor_pixels(before_yx):
    # A stride-four mean/nearest-neighbor model preserves the distinct pooling origin
    # across all four tile seams. Compare it to evaluating the intact reflected frame.
    y, x = np.indices((512, 510))
    source = (y * 510 + x).astype(np.float32)
    start = (128, 124)

    def predict(tile):
        h, w = tile.shape
        return (
            tile.reshape(h // 4, 4, w // 4, 4)
            .mean(axis=(1, 3))
            .repeat(4, axis=0)
            .repeat(4, axis=1)
        )

    padded = np.pad(source, ((0, 0), (before_yx[1], 2 - before_yx[1])), mode="reflect")
    output = predict(padded)
    top, left = (pos + extra for pos, extra in zip(start, before_yx, strict=True))
    expected = output[top : top + 256, left : left + 256]
    np.testing.assert_array_equal(
        predict_with_context(source, start, before_yx, predict), expected
    )
