"""Offline range and Zarr replay checks using tiny synthetic shards."""

import hashlib
import io
import runpy
import sys
from pathlib import Path
from unittest.mock import MagicMock
from xml.etree import ElementTree as ET

import numpy as np
import pytest
import tifffile
from numcodecs import blosc

SCRIPT = Path(__file__).resolve().parents[1] / "qa/windows_dynacell_fixture.py"
prepare = runpy.run_path(str(SCRIPT))["prepare"]
qa = prepare.__globals__


def sha(data):
    return hashlib.sha256(data).hexdigest()


def test_download_requires_explicit_flag(monkeypatch, tmp_path):
    monkeypatch.setattr("http.client.HTTPSConnection", lambda *a, **kw: pytest.fail())
    for args in ([], ["--down"]):
        monkeypatch.setattr(sys, "argv", [str(SCRIPT), *args, str(tmp_path)])
        with pytest.raises(SystemExit) as exit_info:
            runpy.run_path(str(SCRIPT), run_name="__main__")
        assert exit_info.value.code == 2
    assert not list(tmp_path.iterdir())


def test_download_binds_archive_and_payload(monkeypatch):
    connection = MagicMock()
    monkeypatch.setitem(qa, "HTTPSConnection", connection)
    conn = connection.return_value
    response = conn.getresponse.return_value.__enter__.return_value
    response.status = 206
    headers = {
        "Content-Range": "bytes 12-14/7468592820",
        "Content-Length": "3",
        "ETag": qa["ETAG"],
    }
    response.getheader.side_effect = headers.get
    response.read.return_value = b"abc"
    pin = (12, 3, sha(b"abc"))
    assert qa["download"](*pin) == b"abc"
    connection.assert_called_once_with(
        "dynacell.s3.us-west-2.amazonaws.com", timeout=60
    )
    conn.request.assert_called_once_with(
        "GET",
        "/v1/data/aics-hipsc/test/cell.ozx",
        headers={"If-Match": qa["ETAG"], "Range": "bytes=12-14"},
    )
    response.read.assert_called_once_with(4)
    response.read.reset_mock()
    for status in [200, 302]:
        response.status = status
        with pytest.raises(ValueError, match="archive range"):
            qa["download"](*pin)
    response.status = 206
    for key in [*headers, "Transfer-Encoding"]:
        response.getheader.side_effect = {**headers, key: "changed"}.get
        with pytest.raises(ValueError, match="archive range"):
            qa["download"](*pin)
    response.read.assert_not_called()
    response.getheader.side_effect = headers.get
    for invalid in [b"ab", b"abcd", b"xyz"]:
        response.read.return_value = invalid
        with pytest.raises(ValueError, match="SHA-256"):
            qa["download"](*pin)


def shard(volume):
    index = np.full((2, 1, 8, 8, 8, 2), 2**64 - 1, dtype="<u8")
    payload = bytearray()
    # Reverse physical order so the decoder must use the index.
    for z in reversed(range(5)):
        block = blosc.compress(
            volume[z * 8 : (z + 1) * 8],
            typesize=4,
            cname=b"zstd",
            clevel=1,
            shuffle=blosc.BITSHUFFLE,
        )
        index[0, 0, z, 0, 0] = len(payload), len(block)
        payload.extend(block)
    return bytes(payload) + index.tobytes() + bytes(4)


def test_replay_exact_czyx_only(tmp_path, monkeypatch):
    pair = np.arange(2 * 40 * 7 * 11, dtype="<f4").reshape(2, 40, 7, 11)
    shards = {
        pin: shard(channel) for pin, channel in zip(qa["SHARDS"], pair, strict=True)
    }
    monkeypatch.setitem(qa, "SHAPE", pair.shape)
    monkeypatch.setitem(qa, "download", lambda *pin: shards[pin])
    with pytest.raises(ValueError, match="voxel"):
        prepare(tmp_path)
    monkeypatch.setitem(qa, "VOXEL_SHA", sha(pair))
    # Capture the synthetic TIFF before cleanup to inspect its complete contents.
    saved = []
    write = tifffile.imwrite

    def capture(path, *args, **kwargs):
        write(path, *args, **kwargs)
        saved.append(path.read_bytes())

    monkeypatch.setattr(tifffile, "imwrite", capture)
    with pytest.raises(ValueError, match="OME-TIFF"):
        prepare(tmp_path)
    assert not list(tmp_path.iterdir())
    with tifffile.TiffFile(io.BytesIO(saved[0])) as tif:
        assert tif.series[0].axes == "CZYX"
        np.testing.assert_array_equal(tif.asarray(), pair)
        pixels = ET.fromstring(tif.ome_metadata).find(".//{*}Pixels")
        assert [c.get("Name") for c in pixels.findall("{*}Channel")] == [
            "Phase3D",
            "Nuclei",
        ]
        assert [pixels.get("PhysicalSize" + a) for a in "ZYX"] == [
            "0.29",
            "0.108",
            "0.108",
        ]
        assert all(pixels.get("PhysicalSize" + a + "Unit") == "µm" for a in "ZYX")
    monkeypatch.setitem(qa, "TIFF_BYTES", len(saved[0]))
    with pytest.raises(ValueError, match="OME-TIFF"):
        prepare(tmp_path)
    assert not list(tmp_path.iterdir())
    monkeypatch.setitem(qa, "TIFF_SHA", sha(saved[0]))
    prepare(tmp_path)
    target = tmp_path / "pair.ome.tif"
    assert target.read_bytes() == saved[0]
    target.write_bytes(b"unrelated")
    monkeypatch.setitem(qa, "download", lambda *pin: pytest.fail("unexpected download"))
    with pytest.raises(FileExistsError):
        prepare(tmp_path)
    assert target.read_bytes() == b"unrelated"
