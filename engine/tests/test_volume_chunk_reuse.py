"""An OME-Zarr slab may be reused only during a single, bounded volume read."""

import base64
import hashlib
import os
from pathlib import Path

import numpy as np
import pytest
from numcodecs import Zlib
from test_ome_zarr import _store

from loci_engine.ome_zarr import OMEZarrPlaneRequest, OMEZarrSession, OMEZarrSourceChangedError
from loci_engine.viewer_volume import build_volume_payload
from loci_engine.zarr_adapter import ZarrAdapter


def _track(session, monkeypatch):
    decoded = []
    original = session._decode_chunk

    def count(spec, coordinate):
        decoded.append((spec.relative_path, coordinate))
        return original(spec, coordinate)

    monkeypatch.setattr(session, "_decode_chunk", count)
    return decoded


@pytest.mark.parametrize("order", ["F", "C"])
def test_verified_volume_uses_bricks_across_z_but_not_levels_or_time(tmp_path, monkeypatch, order):
    path, arrays = _store(
        tmp_path,
        shapes=((2, 2, 8, 48, 64), (2, 2, 8, 24, 32)),
        chunks=(1, 1, 4, 16, 16),
        dtype=">u2",
        compressor=Zlib(),
        order=order,
    )
    session = ZarrAdapter(str(path))
    try:
        decoded = _track(session.store, monkeypatch)
        args = dict(
            source_id="1" * 32,
            channel_indices=[1, 0],
            target_long_axis=32,
            t=1,
            focus_region_xyzxyz=(44, 63, 28, 47, 1, 7),
        )
        result = build_volume_payload(session, **args)
        assert result["context"]["level"] == 1
        assert result["focus"]["level"] == 0
        assert len(decoded) == len(set(decoded))
        for name in ("context", "focus"):
            block = result[name]
            native = arrays[block["level"]]
            x, y, z = block["sampling"]["source_indices_xyz"]
            expected = (
                np.stack([native[1, c][np.ix_(z, y, x)] for c in [1, 0]], axis=-1)
                .astype("<u2")
                .tobytes()
            )
            assert base64.b64decode(block["data_base64"], validate=True) == expected
            assert hashlib.sha256(expected).hexdigest() == block["data_sha256"]
            sampling = block["sampling"]
            assert sampling["estimated_aggregate_bytes"] <= sampling["aggregate_budget_bytes"]
        count = len(decoded)
        # Previously cached bricks cannot survive a new volume transaction.
        assert build_volume_payload(session, **args) == result
        assert len(decoded) == count * 2
        monkeypatch.setattr(session, "volume_region_reader", session.region_reader)
        uncached = build_volume_payload(session, **args)
        assert len(decoded) > count * 3
        for name in ("context", "focus"):
            actual, old = result[name], uncached[name]
            for key in ("estimated_aggregate_bytes", "peak_source_read_bytes"):
                assert actual["sampling"].pop(key) >= old["sampling"].pop(key)
            assert actual == old
    finally:
        session.close()


def test_slab_evicts_on_pressure_and_time_change(tmp_path, monkeypatch):
    path, arrays = _store(tmp_path, chunks=(1, 1, 4, 8, 8))
    with OMEZarrSession(path) as session, session.plane_reader(reuse_z_chunks=True) as read:
        decoded = _track(session, monkeypatch)
        for t, z, budget, count in [
            (0, 0, 2688, 1),
            (0, 1, 2688, 1),
            (1, 0, 2688, 2),
            (1, 1, 2176, 3),
            (1, 2, 2688, 4),
            (1, 3, 2688, 4),
        ]:
            plane = read(OMEZarrPlaneRequest(t=t, z=z, width=8, height=8, budget_bytes=budget))
            assert plane.estimated_peak_bytes <= budget
            assert len(decoded) == count
            np.testing.assert_array_equal(plane.values, arrays[0][t, 0, z, :8, :8])


@pytest.mark.parametrize("mutation", ["overwrite", "hardlink", "replace"])
def test_reused_chunk_rechecks_descriptor_and_poisons_changed_transaction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mutation: str
):
    path, _ = _store(tmp_path)
    chunk = path / "0" / "0.0.0.0.0"
    with OMEZarrSession(path) as session, pytest.raises(OMEZarrSourceChangedError):
        decoded = _track(session, monkeypatch)
        with session.plane_reader(reuse_z_chunks=True) as read:
            read(OMEZarrPlaneRequest(z=0, width=2, height=2))
            if mutation == "overwrite":
                chunk.write_bytes(b"x")
            elif mutation == "replace":
                replacement = tmp_path / "replacement"
                replacement.write_bytes(chunk.read_bytes())
                replacement.replace(chunk)
            else:
                os.link(chunk, tmp_path / "extra")
            with pytest.raises(OMEZarrSourceChangedError):
                read(OMEZarrPlaneRequest(z=1, width=2, height=2))
            with pytest.raises(OMEZarrSourceChangedError, match="transaction"):
                read(OMEZarrPlaneRequest(z=3, width=2, height=2))
            assert len(decoded) == 1
