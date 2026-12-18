"""Offline checks for movie preparation, without publisher assets or inference."""

import hashlib
import io
import json
import runpy
import zipfile
from pathlib import Path

import numpy as np
import pytest
import tifffile

ROOT = Path(__file__).resolve().parents[2]
prepare = runpy.run_path(str(ROOT / "scripts/qa/windows_organoid_fixture.py"))[
    "prepare"
]
qa = prepare.__globals__


def pin(data):
    return len(data), hashlib.sha256(data).hexdigest()


def test_pins_agree_with_credited_assets():
    credit = json.loads(
        (
            ROOT
            / "desktop/src/renderer/model-zoo/examples/organoidtracker-2/credit.json"
        ).read_bytes()
    )
    assert qa["MOVIE"][1] == credit["sourceMemberSha256"]
    assert qa["MEMBER"] == credit["sourceMember"]
    assert qa["CROP"][1] == credit["sourceFiles"]["organoid-roi.ome.tif"]
    assert qa["ORACLE"][1] == credit["sourceFiles"]["organoid-roi-reference.json"]


def test_verified_member_only(tmp_path, monkeypatch):
    source = tmp_path / "example.zip"
    movie = b"movie"
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr(qa["MEMBER"], movie)
        archive.writestr("extra", b"unused")
    for name, key in [
        ("organoid-roi-reference.json", "ORACLE"),
        ("models_all.zip", "MODELS"),
    ]:
        (tmp_path / name).write_bytes(name.encode())
        monkeypatch.setitem(qa, key, pin(name.encode()))
    monkeypatch.setitem(qa, "EXAMPLE", pin(source.read_bytes()))
    monkeypatch.setitem(qa, "MOVIE", pin(b"wrong"))
    target = tmp_path / "organoid-roi.ome.tif"
    with pytest.raises(ValueError, match="SHA-256"):
        prepare(source, tmp_path)
    assert not target.exists()
    monkeypatch.setitem(qa, "MOVIE", pin(movie))
    monkeypatch.setitem(qa, "crop", lambda stream: stream.read())
    prepare(source, tmp_path)
    assert target.read_bytes() == movie
    assert not (tmp_path / "extra").exists()
    with pytest.raises(FileExistsError):
        prepare(source, tmp_path)
    assert target.read_bytes() == movie


def test_crop_coordinates_and_metadata(monkeypatch):
    class Pages:
        def __getitem__(self, i):
            self.index = i
            return self

        def asarray(self):
            y, x = np.ogrid[:512, :512]
            return (self.index + 2 * y + 3 * x).astype("<u2")

    class Movie:
        axes = "TZYX"
        shape = (51, 30, 512, 512)
        pages = Pages()

        def __enter__(self):
            self.series = [self]
            return self

        def __exit__(self, *args):
            pass

    with monkeypatch.context() as patch:
        patch.setattr(tifffile, "TiffFile", lambda *a, **kw: Movie())
        with pytest.raises(ValueError, match="SHA-256"):
            qa["crop"](None)
        patch.setitem(qa, "verify", lambda *args: None)
        data = qa["crop"](None)
    with tifffile.TiffFile(io.BytesIO(data)) as tif:
        assert tif.series[0].axes == "TZYX"
        assert tif.series[0].shape == (2, 30, 64, 96)
        assert 'TimeIncrement="720.0"' in tif.ome_metadata
        assert 'PhysicalSizeZ="2.0"' in tif.ome_metadata
        assert 'PhysicalSizeY="0.32"' in tif.ome_metadata
        assert 'PhysicalSizeX="0.32"' in tif.ome_metadata
        t, z, y, x = np.ogrid[:2, :30, :64, :96]
        np.testing.assert_array_equal(
            tif.asarray(), (30 + t) * 30 + z + 2 * (224 + y) + 3 * (128 + x)
        )
