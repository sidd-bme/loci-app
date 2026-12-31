"""The packaged CPU fast path must produce the same field at every allowance."""

from threading import Barrier, Event, get_ident

import numpy as np
import pytest

from loci_engine import training_config as cfg
from loci_engine import training_models as models
from loci_engine.training_pixels import tiled_logits


def _tile(batch):
    # Include a tile-specific response so an incorrect ordering changes overlaps.
    return np.repeat(batch - batch[:, :, :1, :1], 4, axis=1)


@pytest.mark.parametrize("workers", [2, 3])
def test_out_of_order_tiles_are_bit_exact_and_checks_stay_on_caller(workers):
    x = np.random.default_rng(843).normal(size=(117, 259)).astype(np.float32)
    original = x.copy()
    owner = get_ident()
    entered = Barrier(workers, timeout=10)
    other_finished = Event()
    starts = x[0, : 48 * workers : 48].tolist()
    completed = []
    checks = []

    def forward(batch):
        assert get_ident() != owner
        value = float(batch[0, 0, 0, 0])
        if value in starts:
            entered.wait()
            if value == starts[0]:
                assert other_finished.wait(10)
            completed.append(value)
            other_finished.set()
        return _tile(batch)

    serial = tiled_logits(x, 64, _tile)
    actual = tiled_logits(
        x, 64, forward, lambda: checks.append(get_ident()), concurrent_tiles=workers
    )
    assert completed[0] != starts[0] and sorted(completed) == sorted(starts)
    assert checks and set(checks) == {owner}
    assert serial.tobytes() == actual.tobytes()
    np.testing.assert_array_equal(x, original)


def test_cancel_never_queues_an_entire_field():
    x = np.arange(129 * 400, dtype=np.float32).reshape(129, 400)
    calls = []

    def forward(batch):
        calls.append(float(batch.min()))
        return _tile(batch)

    def cancel():
        if calls:
            raise InterruptedError

    with pytest.raises(InterruptedError):
        tiled_logits(x, 64, forward, cancel, concurrent_tiles=3)
    # map may cancel a queued tile before it starts. The next group must
    # never be submitted, even on a machine with many spare threads.
    assert 0 in calls and len(calls) == len(set(calls))
    assert set(calls) <= {0, 48, 96}


@pytest.mark.parametrize("bad", [True, False])
def test_parallel_prediction_propagates_invalid_tiles_and_failures(bad):
    x = np.arange(108 * 213, dtype=np.float32).reshape(108, 213)

    def forward(batch):
        if batch.min() == 48:
            if bad:
                return _tile(batch) * np.nan
            raise RuntimeError("decoder stopped")
        return _tile(batch)

    with pytest.raises(ValueError if bad else RuntimeError, match="tensor" if bad else "stopped"):
        tiled_logits(x, 64, forward, concurrent_tiles=3)


@pytest.mark.parametrize("workers", [0, True, 1.0, 4])
def test_invalid_worker_count(workers):
    x = np.ones((64, 64), dtype=np.float32)
    with pytest.raises(ValueError, match="concurrency"):
        tiled_logits(x, 64, _tile, concurrent_tiles=workers)


def test_single_tile_does_not_start_a_worker():
    x = np.ones((33, 64), dtype=np.float32)
    seen = []

    def forward(batch):
        seen.append(get_ident())
        return _tile(batch)

    assert tiled_logits(x, 64, forward, concurrent_tiles=3).shape == (4, 33, 64)
    assert seen == [get_ident()]


def test_cpu_prediction_uses_only_the_tiles_that_fit(monkeypatch):
    monkeypatch.setattr(models.os, "cpu_count", lambda: 8)
    config = dict(cfg.DEFAULTS, device="cuda", architecture="large", batch_size=8)
    shape = (520, 696)

    def plan(limit, dims=shape):
        return models._inference_plan(config, dims, limit, 3, parallel=True)

    def peak(n):
        return cfg.budget(dict(config, batch_size=n, device="cpu"), *shape, 1)[
            "peak_estimate_bytes"
        ]

    for n in (1, 2, 3):
        assert plan(peak(n)) == (peak(n), n)
    with pytest.raises(ValueError, match="estimated"):
        plan(peak(1) - 1)
    assert plan(peak(3) - 1) == (peak(2), 2)
    assert models._require_inference_budget(config, shape, peak(3)) == peak(1)
    assert plan(2**32, (82, 256))[1] == 1
    config["downsample"] = 4
    assert plan(2**32)[1] == 1
    config["downsample"] = 1
    monkeypatch.setattr(models.os, "cpu_count", lambda: 2)
    assert plan(2**32)[1] == 1
    assert config["batch_size"] == 8 and config["device"] == "cuda"


@pytest.mark.parametrize("factor", [1, 2, 4])
@pytest.mark.parametrize("height,width", [(256, 384), (256, 448), (256, 449), (257, 257)])
def test_estimate_reserves_only_real_tiles(monkeypatch, height, width, factor):
    from loci_engine.training_pixels import normalize

    monkeypatch.setattr(models.os, "cpu_count", lambda: 8)
    config = dict(cfg.DEFAULTS, architecture="large", downsample=factor)
    shape = ((height - 1) * factor + 1, (width - 1) * factor + 1)
    plane = normalize(np.arange(np.prod(shape), dtype=np.float32).reshape(shape), factor)
    seen = []

    def forward(batch):
        seen.append(1)
        return _tile(batch)

    tiled_logits(plane, config["patch_size"], forward)
    expected = min(3, len(seen))
    peak = cfg.budget(dict(config, batch_size=expected, device="cpu"), *shape, 1)
    assert models._inference_plan(config, shape, 2**32, 1, parallel=True) == (
        max(peak["peak_estimate_bytes"], np.prod(shape) * 200),
        expected,
    )


def test_measurement_channels_still_bound_native_grid():
    pixels = 3072 * 3072
    config = dict(cfg.DEFAULTS, downsample=4)
    with pytest.raises(ValueError, match="estimated"):
        models._inference_plan(config, (3072, 3072), pixels * (192 + 8 * 4) - 1, 4, parallel=True)


def test_paired_and_transfer_encoders_remain_serial():
    config = dict(cfg.DEFAULTS, architecture=cfg.CPSAM, pretrained=cfg.pretrained_contract())
    assert models._inference_plan(config, (520, 696), 2**32, 1, parallel=True)[1] == 1
    with pytest.raises(ValueError, match="one tile"):
        models.create_predictor(config, {}, concurrent_tiles=2)
    with pytest.raises(ValueError, match="concurrency"):
        tiled_logits(np.ones((270, 990), np.float32), 256, _tile, paired=True, concurrent_tiles=2)
